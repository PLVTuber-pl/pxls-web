'use strict';
(function () {
  let admin = null;
  const userLogins = logins => crel('dl',
    { class: 'logins' },
    logins.map(
      ({ userName, userId, identityProvider }) => [
        crel('dt', identityProvider),
        crel('dd', userId)
      ]
    )
  );
  const genButton = function(s) {
    return $('<button>').css({
      position: 'initial',
      right: 'auto',
      left: 'auto',
      bottom: 'auto'
    }).addClass('text-button').text(s);
  };
  const sendAlert = function(username) {
    return $('<input>').attr('type', 'text').attr('placeholder', __('Send alert...')).keydown(function (evt) {
      if (evt.which === 13) {
        admin.socket.send({
          type: 'admin_message',
          username: username,
          message: this.value
        });
        this.value = '';
      }
      evt.stopPropagation();
    });
  };
  const ban = (function () {
    var self = {
      elements: {
        prompt: $('#prompt')
      },
      init: function () {},
      deinit: function () {},
      prompt: function (s, time, fn) {
        const timeInput = $('<input>').attr('type', 'number').attr('step', 'any').addClass('admin-bannumber').val(time);
        self.elements.prompt.empty().append(
          $('<p>').addClass('text').css({
            fontWeight: 800,
            marginTop: 0
          }).text(s),
          $('<select>').append(
            $('<option>').text(__('Rule #1: Hateful/derogatory speech or symbols')),
            $('<option>').text(__('Rule #2: Nudity, genitalia, or non-PG-13 content')),
            $('<option>').text(__('Rule #3: Multi-account')),
            $('<option>').text(__('Rule #4: Botting')),
            $('<option>').attr('value', 'other').text(__('Other (specify below)'))
          ).css({
            width: '100%',
            'margin-bottom': '1em'
          }),
          $('<textarea>').attr('placeholder', __('Additional information (if applicable)')).css({
            width: '100%',
            height: '5em'
          }).keydown(function (evt) {
            evt.stopPropagation();
          }),
          $('<div>').addClass('text').append(
            // translator: "Revert pixels of the last *n* hours", part before 'n'
            __('Revert pixels of the last '),
            timeInput,
            // translator: "Revert pixels of the last *n* hours", part after 'n'
            __(' hours')
          ),
          $('<div>').addClass('buttons').append(
            genButton('Cancel').click(function () {
              self.elements.prompt.fadeOut(200);
            }),
            genButton('Ban').addClass('dangerous-button').click(function () {
              const selectedRule = self.elements.prompt.find('select').val();
              const textarea = self.elements.prompt.find('textarea').val().trim();
              let msg = selectedRule;
              if (selectedRule === 'other') {
                if (textarea === '') {
                  alert.show(__('You must specify the details.'));
                  return;
                }
                msg = textarea;
              } else if (textarea !== '') {
                msg += '; additional information: ' + textarea;
              }
              fn(msg, parseFloat(timeInput.val()));
              self.elements.prompt.fadeOut(200);
            })
          )
        ).fadeIn(200);
      },
      ban_internal: function (username, fn, msg, doneMsg, path, time) {
        self.prompt(msg, time ? 0 : 24, function (reason, length) {
          var data = {
            username: username,
            reason: reason,
            rollback_time: length * 3600
          };
          if (time) {
            data.time = time;
          }
          $.post(path, data, function () {
            admin.modal.showText(`${doneMsg} ${username}`);
            if (fn) {
              fn();
            }
          }).fail(function () {
            admin.modal.showText(__('Something went wrong! Perhaps insufficient permissions?'));
          });
        });
      },
      shadow: function (username, fn) {
        self.ban_internal(username, fn, __('Shadowban user'), __('Shadowbanned user'), '/admin/shadowban');
      },
      perma: function (username, fn) {
        self.ban_internal(username, fn, __('Permaban user'), __('Permabanned user'), '/admin/permaban');
      },
      ban: function (username, time, fn) {
        self.ban_internal(username, fn, __('Ban user'), __('Banned user'), '/admin/ban', time);
      },
      ban_24h: function (username, fn) {
        self.ban(username, 24 * 3600, fn);
      },
      unban: function (username, reason, fn) {
        if (typeof reason === 'function') {
          reason = '';
          fn = reason;
        }
        $.post('/admin/unban', {
          username,
          reason
        }, function () {
          admin.modal.showText(__(`Unbanned user ${username}`), { modalOpts: { closeExisting: true } });
          if (fn) {
            fn();
          }
        });
      }
    };
    return {
      init: self.init,
      deinit: self.deinit,
      shadow: self.shadow,
      perma: self.perma,
      ban: self.ban,
      ban_24h: self.ban_24h,
      unban: self.unban
    };
  })();
  const style = (function () {
    var self = {
      elements: {
        // PLVTuber: versioned like the page's own CSS, so a deploy is not hidden behind a cached copy
        sheet: $('<link>', {
          rel: 'stylesheet',
          href: '/admin/admin.css?v=' + encodeURIComponent(($('meta[name="pxls-asset-version"]').attr('content')) || Date.now().toString(36))
        })
      },
      init: function () {
        self.elements.sheet.appendTo(document.head);
      },
      deinit: function () {
        self.elements.sheet.remove();
      }
    };
    return {
      init: self.init,
      deinit: self.deinit
    };
  })();
  const checkUser = (function () {
    const self = {
      elements: {
        check: $('<div>').addClass('message floating-panel')
      },
      callback: function (data) {
        const delta = (data.banExpiry - (new Date()).getTime()) / 1000;
        const chatbanDelta = (data.chatbanExpiry - (new Date()).getTime()) / 1000;
        const secs = Math.floor(delta % 60);
        const secsStr = secs < 10 ? '0' + secs : secs;
        const minutes = Math.floor((delta / 60)) % 60;
        const minuteStr = minutes < 10 ? '0' + minutes : minutes;
        const hours = Math.floor(delta / 3600);
        const hoursStr = hours < 10 ? '0' + hours : hours;
        let bannedStr = '';
        let expiracyStr = hoursStr + ':' + minuteStr + ':' + secsStr;
        let chatbannedStr = '';
        if (data.shadowBanned) {
          // translator: Context: ban type
          bannedStr = __('shadow');
          expiracyStr = __('never');
        } else if (data.banExpiry === 0) {
          bannedStr = __('permanent');
          expiracyStr = __('never');
        } else {
          bannedStr = data.banned ? __('Yes') : __('No');
        }
        chatbannedStr = data.chatbanIsPerma ? __('Yes (permanent)') : (data.chatBanned ? __('Yes') : __('No'));
        const items = [
          [__('Username'), crel('a', {
            href: `https://admin.${location.host}/userinfo/${data.username}`,
            target: '_blank'
          }, data.username)],
          [__('Profile'), crel('a', { href: `/profile/${data.username}`, target: '_blank' }, data.username)],
          [__('Logins'), data.allLogins
            ? userLogins(data.allLogins)
            : null
          ],
          [__('Roles'), data.roles.map(role => role.name).join(', ')],
          [__('Pixels'), data.pixelCount],
          [__('All Time Pixels'), data.pixelCountAllTime],
          [__('Rename Requested'), data.renameRequested ? 'Yes' : 'No'],
          [__('Banned'), bannedStr],
          [__('Chatbanned'), chatbannedStr]
        ];
        if (data.banned) {
          items.push([__('Ban Reason'), data.ban_reason]);
          items.push([__('Ban Expiracy'), expiracyStr]);
        }
        if (data.chatBanned) {
          items.push([__('Chatban Reason'), App.chat.canvasBanRespected && !data.chatbanReason ? __('(canvas ban)') : data.chatbanReason]);
          if (!data.isChatbanPerma) {
            const chatbannedExpiracyStr = App.chat.canvasBanRespected && chatbanDelta < 0 ? __('when canvas ban ends') : `${chatbanDelta >> 0}s`;
            items.push([__('Chatban Expires'), chatbannedExpiracyStr]);
          }
        }
        self.elements.check.empty().append(
          $('<div>').addClass('content').append(
            $.map(items, function ([name, value]) {
              if (value == null) {
                return null;
              }

              return $('<div>').append(
                $('<b>').text(name + ': '),
                typeof value === 'string' ? $('<span>').text(value) : value
              );
            }),
            (admin.user.hasPermission('user.alert') ? $('<div>').append(sendAlert(data.username)) : ''),
            $('<div>').append(
              genButton(__('Ban (24h)')).click(function () {
                ban.ban_24h(data.username, function () {
                  self.elements.check.fadeOut(200);
                });
              }),
              (admin.user.hasPermission('user.permaban') ? genButton(__('Permaban')).click(function () {
                ban.perma(data.username, function () {
                  self.elements.check.fadeOut(200);
                });
              }) : '')
            ),
            $('<div>').append(
              (data.banned ? genButton(__('Unban')).click(() => self.popUnban(data.username)) : ''),
              (admin.user.hasPermission('user.shadowban') ? genButton(__('Shadowban')).click(function () {
                ban.shadow(data.username, function () {
                  self.elements.check.fadeOut(200);
                });
              }) : '')
            ),
            crel('div',
              crel('button', {
                class: 'text-button',
                'data-action': 'chatban',
                'data-target': data.username,
                style: 'position: initial; right: auto; left: auto; bottom: auto;',
                onclick: admin.chat._handleActionClick
              }, 'Chat (un)ban'),
              crel('button', {
                class: 'text-button',
                'data-action': 'purge',
                'data-target': data.username,
                style: 'position: initial; right: auto; left: auto; bottom: auto;',
                onclick: admin.chat._handleActionClick
              }, 'Chat purge'),
              crel('button', {
                class: 'text-button',
                'data-action': 'lookup-chat',
                'data-target': data.username,
                style: 'position: initial; right: auto; left: auto; bottom: auto;',
                onclick: admin.chat._handleActionClick
              }, 'Chat lookup')
            ),
            (admin.user.hasPermission('user.namechange.flag') ? crel('div',
              crel('button', {
                class: 'text-button',
                'data-action': 'request-rename',
                'data-target': data.username,
                style: 'position: initial; right: auto; left: auto; bottom: auto;',
                onclick: admin.chat._handleActionClick
              }, 'Request Rename'),
              (admin.user.hasPermission('user.namechange.force') ? crel('button', {
                class: 'text-button',
                'data-action': 'force-rename',
                'data-target': data.username,
                style: 'position: initial; right: auto; left: auto; bottom: auto;',
                onclick: admin.chat._handleActionClick
              }, 'Force Rename') : '')
            ) : ''),
            $('<div>').append(
              $('<b>').text(__('Custom ban length: ')), '<br>',
              $('<input>').attr('type', 'number').attr('step', 'any').addClass('admin-bannumber').val(24),
              ' hours ',
              genButton('Ban').click(function () {
                ban.ban(data.username, parseFloat($(this).parent().find('input').val()) * 3600, function () {
                  self.elements.check.fadeOut(200);
                });
              })
            )
          ),
          genButton(__('Close')).addClass('float-right').click(function () {
            self.elements.check.fadeOut(200);
          })
        ).fadeIn(200);
      },
      init: function () {
        self.elements.check.hide().appendTo(document.getElementById('messages'));
      },
      deinit: function () {
        self.elements.check.remove();
      },
      check: function (arg, type = 'username') {
        const toPost = {};
        toPost[type] = arg;
        $.post('/admin/check', toPost, self.callback).fail(function () {
          // translator: Admin check. Example: type = 'username', arg = 'pxlsuser94'
          admin.modal.showText(__(`${type} ${arg} not found.`));
        });
      },
      popUnban: username => {
        const btnSubmit = crel('button', { class: 'text-button', type: 'submit' }, __('Unban'));
        const txtUnbanReason = crel('input', { type: 'text', required: 'true' });
        const lblUnbanReason = crel('label', __('Unban Reason:') + ' ', txtUnbanReason);

        txtUnbanReason.addEventListener('keydown', e => e.stopPropagation());

        const unbanWrapper = crel('form', { class: 'chatmod-container' },
          crel('p', __(`Unbanning ${username}`)),
          lblUnbanReason,
          crel('div', { class: 'buttons' },
            crel('button', {
              class: 'text-button',
              type: 'button',
              onclick: () => { admin.modal.closeAll(); }
            }, __('Cancel')),
            btnSubmit
          )
        );

        unbanWrapper.onsubmit = e => {
          e.preventDefault();
          ban.unban(username, txtUnbanReason.value, function () {
            self.elements.check.fadeOut(200);
          });
        };

        admin.modal.show(admin.modal.buildDom(
          crel('h2', { class: 'modal-title' }, __('Unban')),
          unbanWrapper
        ));
      }
    };
    return {
      init: self.init,
      deinit: self.deinit,
      check: self.check,
      popUnban: self.popUnban
    };
  })();
  // PLVTuber: reports. Players report pixels and chat messages, and the server files its own
  // report when an account signs in from an IP another account used. This lists them all,
  // keeps a live count on the MOD panel, and lets a moderator claim, close with a note,
  // reopen, jump to the pixel, check the accounts involved and look for accounts on the same IP.
  const reports = (function () {
    const KIND_LABELS = {
      canvas: __('Canvas'),
      chat: __('Chat'),
      system: __('Automatic (IP match)')
    };
    const QUICK_NOTES = [
      __('Account banned'),
      __('No rule broken'),
      __('Duplicate of another report'),
      __('Already handled')
    ];
    const self = {
      status: 'open',
      items: [],
      openCount: 0,
      loading: false,
      modalEl: null,
      bodyEl: null,
      badgeEl: null,
      active: false,
      init: function () {
        self.active = true;
        self.badgeEl = crel('span', { class: 'admin-reports-badge hidden' }, '0');
        // The socket has no way to remove a listener, and the admin script is set up again
        // on every sign-in, so listeners of an old setup check `active` and do nothing.
        admin.socket.on('received_report', self.onReceived);
        admin.socket.on('report_updated', self.onUpdated);
        self.fetch();
      },
      deinit: function () {
        if (!self.active) return;
        self.active = false;
        self.close();
      },
      canManage: function () {
        return admin.user.hasPermission('reports.manage');
      },
      button: function () {
        const button = crel('button', { class: 'text-button admin-reports-button', type: 'button' },
          crel('i', { class: 'fas fa-flag' }), ' ', __('Reports'), ' ', self.badgeEl);
        button.addEventListener('click', () => self.open());
        return button;
      },
      setCount: function (n) {
        self.openCount = n >> 0;
        self.badgeEl.textContent = String(self.openCount);
        self.badgeEl.classList.toggle('hidden', self.openCount === 0);
        if (self.tabCountEl) self.tabCountEl.textContent = String(self.openCount);
      },
      onReceived: function (data) {
        if (!self.active) return;
        const text = data.report_type === 'CHAT'
          ? __('A new chat report has been received.')
          : __('A new canvas report has been received.');
        const content = crel('p', { class: 'admin-reports-slidein' }, text, ' ', crel('u', __('Open reports')));
        content.addEventListener('click', () => self.open());
        new SLIDEIN.Slidein(content, 'flag').show().closeAfter(8000);
        self.fetch();
      },
      onUpdated: function (data) {
        if (!self.active) return;
        self.setCount(data.openCount);
        if (self.modalEl) self.fetch();
      },
      fetch: function () {
        self.loading = true;
        if (self.modalEl) self.render();
        $.getJSON('/admin/reports', { status: self.status }).done(function (data) {
          self.items = data.reports || [];
          self.setCount(data.openCount);
        }).fail(function () {
          self.items = null;
        }).always(function () {
          self.loading = false;
          if (self.modalEl) self.render();
        });
      },
      open: function () {
        if (self.modalEl && document.body.contains(self.modalEl)) {
          self.fetch();
          return;
        }
        self.bodyEl = crel('div', { class: 'admin-reports' });
        self.modalEl = admin.modal.buildDom(crel('h2', { class: 'modal-title' }, __('Reports')), self.bodyEl);
        self.modalEl.classList.add('admin-reports-modal');
        admin.modal.show(self.modalEl, { closeExisting: true }).on($.modal.AFTER_CLOSE, function () {
          self.modalEl = null;
          self.bodyEl = null;
        });
        self.fetch();
      },
      close: function () {
        if (self.modalEl) admin.modal.closeAll();
        self.modalEl = null;
        self.bodyEl = null;
      },
      setStatus: function (status) {
        if (self.status === status) return;
        self.status = status;
        self.items = [];
        self.fetch();
      },
      formatTime: function (seconds) {
        if (!seconds) return '';
        return new Date(seconds * 1000).toLocaleString('pl-PL', {
          timeZone: 'Europe/Warsaw', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
        });
      },
      person: function (p, fallback) {
        if (!p) return crel('span', { class: 'admin-reports-muted' }, fallback || '?');
        const link = crel('button', { class: 'admin-reports-person', type: 'button', title: __('Check user') }, p.name);
        link.addEventListener('click', () => {
          self.close();
          checkUser.check(p.name);
        });
        return crel('span', link, p.banned
          ? crel('span', { class: 'admin-reports-tag danger' }, p.permaBanned ? __('permanent ban') : __('banned'))
          : null);
      },
      post: function (path, data) {
        return $.post(path, data).done(function (res) {
          if (res && typeof res.openCount === 'number') self.setCount(res.openCount);
          self.fetch();
        }).fail(function (xhr) {
          admin.modal.showText(xhr.responseText || __('Something went wrong! Perhaps insufficient permissions?'), { modalOpts: { closeExisting: false } });
        });
      },
      promptClose: function (report, row) {
        const note = crel('textarea', { class: 'admin-reports-note', maxlength: '500', placeholder: __('What was done? (required)') });
        note.addEventListener('keydown', e => e.stopPropagation());
        const quick = crel('div', { class: 'admin-reports-quick' }, QUICK_NOTES.map(text => {
          const b = crel('button', { class: 'text-button', type: 'button' }, text);
          b.addEventListener('click', () => { note.value = note.value ? note.value + '. ' + text : text; note.focus(); });
          return b;
        }));
        const cancel = crel('button', { class: 'text-button', type: 'button' }, __('Cancel'));
        const save = crel('button', { class: 'text-button', type: 'button' }, __('Close report'));
        const form = crel('div', { class: 'admin-reports-closeform' }, quick, note, crel('div', { class: 'admin-reports-actions' }, cancel, save));
        cancel.addEventListener('click', () => form.remove());
        save.addEventListener('click', () => {
          if (!note.value.trim()) {
            note.focus();
            return;
          }
          self.post('/admin/reports/close', { kind: report.kind, id: report.id, resolution: note.value.trim() });
        });
        row.appendChild(form);
        note.focus();
      },
      showAlts: function (username, host) {
        host.textContent = __('Loading...');
        $.getJSON('/admin/reports/alts', { username }).done(function (accounts) {
          host.textContent = '';
          if (!accounts.length) {
            host.textContent = __('No data.');
            return;
          }
          const others = accounts.filter(a => !a.self);
          host.appendChild(crel('p', { class: 'admin-reports-muted' }, others.length
            ? __('Accounts that used the same IP (IPs shown as short hashes):')
            : __('No other account used the same IP.')));
          host.appendChild(crel('table', { class: 'admin-reports-alts' },
            crel('thead', crel('tr',
              crel('th', __('Username')), crel('th', __('Joined')), crel('th', __('Pixels')), crel('th', __('Days together')), crel('th', __('IP')), crel('th', ''))),
            crel('tbody', accounts.map(a => crel('tr', { class: a.self ? 'self' : '' },
              crel('td', self.person({ name: a.name, banned: a.banned, permaBanned: a.permaBanned })),
              crel('td', self.formatTime(Math.floor(a.signupTime / 1000))),
              crel('td', String(a.pixelsAllTime)),
              crel('td', a.self ? '' : String(a.daysTogether || '-')),
              crel('td', a.sharedIps.map((code, i) => [i ? ', ' : '', ipBans.codeLink(code)])),
              crel('td', a.self ? __('(this account)') : '')
            )))
          ));
        }).fail(function () {
          host.textContent = __('Could not load the accounts.');
        });
      },
      row: function (r) {
        const manage = self.canManage();
        const el = crel('article', { class: `admin-reports-item kind-${r.kind}` });
        const head = crel('header', { class: 'admin-reports-head' },
          crel('span', { class: `admin-reports-tag kind-${r.kind}` }, KIND_LABELS[r.kind] || r.kind),
          r.kind === 'system' && r.ipDays
            ? crel('span', { class: 'admin-reports-tag' + (r.ipDays >= 2 ? ' danger' : '') }, r.ipDays >= 2
              ? __('Repeats') + ': ' + r.ipDays + ' ' + __('days')
              : __('First time'))
            : null,
          crel('span', { class: 'admin-reports-muted' }, `#${r.id} · ${self.formatTime(r.time)}`),
          r.claimedBy && !r.closed
            ? crel('span', { class: 'admin-reports-tag' }, __('Claimed by') + ' ' + r.claimedBy.name)
            : null
        );
        el.appendChild(head);

        const who = crel('div', { class: 'admin-reports-who' });
        if (r.kind !== 'system') {
          // No reporter: filed by the server (the word filter blocked the message).
          who.appendChild(crel('span', crel('b', __('Reported by') + ': '), self.person(r.reporter, __('Chat filter'))));
        }
        who.appendChild(crel('span', crel('b', (r.kind === 'system' ? __('Account') : __('Reported')) + ': '), self.person(r.reported)));
        el.appendChild(who);

        if (r.kind === 'chat') {
          el.appendChild(crel('blockquote', { class: 'admin-reports-chat' }, r.chatMessage || __('(message not found)')));
        }
        if (r.message) {
          el.appendChild(crel('p', { class: 'admin-reports-message' }, r.message));
        }

        const tools = crel('div', { class: 'admin-reports-actions' });
        if (r.kind === 'canvas' && r.x != null) {
          const go = crel('button', { class: 'text-button', type: 'button' },
            r.pixelColor ? crel('span', { class: 'admin-reports-swatch', style: `background:${r.pixelColor}` }) : null,
            ` (${r.x}, ${r.y})`);
          go.title = r.pixelCurrent === false ? __('The reported pixel has been painted over since.') : __('Show on the canvas');
          go.addEventListener('click', () => {
            self.close();
            App.centerBoardOn(r.x, r.y);
          });
          tools.appendChild(go);
        }
        const altsHost = crel('div', { class: 'admin-reports-altsbox' });
        if (r.reported) {
          const alts = crel('button', { class: 'text-button', type: 'button' }, __('Same IP'));
          alts.addEventListener('click', () => self.showAlts(r.reported.name, altsHost));
          tools.appendChild(alts);
        }
        if (manage && !r.closed) {
          // Unclaimed: claim it. Claimed by me: let it go. Claimed by someone else: take it over.
          const mine = !!r.claimedBy && r.claimedBy.name === admin.user.getUsername();
          const label = !r.claimedBy ? __('Claim') : (mine ? __('Release') : __('Take over'));
          const claim = crel('button', { class: 'text-button', type: 'button' }, label);
          claim.addEventListener('click', () => self.post('/admin/reports/claim', mine
            ? { kind: r.kind, id: r.id, release: '1' }
            : { kind: r.kind, id: r.id }));
          tools.appendChild(claim);
          const close = crel('button', { class: 'text-button', type: 'button' }, __('Close…'));
          close.addEventListener('click', () => {
            if (!el.querySelector('.admin-reports-closeform')) self.promptClose(r, el);
          });
          tools.appendChild(close);
        }
        if (manage && r.closed) {
          const reopen = crel('button', { class: 'text-button', type: 'button' }, __('Reopen'));
          reopen.addEventListener('click', () => self.post('/admin/reports/reopen', { kind: r.kind, id: r.id }));
          tools.appendChild(reopen);
        }
        el.appendChild(tools);

        if (r.closed) {
          el.appendChild(crel('p', { class: 'admin-reports-resolution' },
            crel('b', __('Closed') + ` ${self.formatTime(r.closedAt)}` + (r.closedBy ? ` (${r.closedBy.name})` : '') + ': '),
            r.resolution || ''));
        } else if (r.resolution) {
          el.appendChild(crel('p', { class: 'admin-reports-resolution admin-reports-muted' }, __('Earlier note') + ': ' + r.resolution));
        }
        el.appendChild(altsHost);
        return el;
      },
      render: function () {
        if (!self.bodyEl) return;
        const tab = (status, label) => {
          const b = crel('button', { class: 'text-button' + (self.status === status ? ' active' : ''), type: 'button' }, label);
          b.addEventListener('click', () => self.setStatus(status));
          return b;
        };
        self.tabCountEl = crel('span', String(self.openCount));
        const refresh = crel('button', { class: 'text-button', type: 'button', title: __('Refresh') }, crel('i', { class: 'fas fa-sync-alt' }));
        refresh.addEventListener('click', () => self.fetch());
        let list;
        if (self.items === null) {
          list = crel('p', { class: 'admin-reports-muted' }, __('Could not load the reports.'));
        } else if (!self.items.length) {
          list = crel('p', { class: 'admin-reports-muted' }, self.loading
            ? __('Loading...')
            : (self.status === 'open' ? __('No open reports.') : __('No closed reports.')));
        } else {
          list = crel('div', { class: 'admin-reports-list' }, self.items.map(self.row));
        }
        self.bodyEl.textContent = '';
        crel(self.bodyEl,
          crel('div', { class: 'admin-reports-tabs' },
            tab('open', [__('Open'), ' (', self.tabCountEl, ')']),
            tab('closed', __('Closed')),
            refresh),
          list);
      }
    };
    return {
      init: self.init,
      deinit: self.deinit,
      open: self.open,
      button: self.button
    };
  })();
  // PLVTuber: personal API tokens for the terminal tool (pxls/scripts/pixelki). A token acts
  // as its owner on staff paths only; it is shown once, and can be revoked here at any time.
  const apiTokens = (function () {
    const DAY_OPTIONS = [
      { days: 90, label: __('90 days') },
      { days: 30, label: __('30 days') },
      { days: 365, label: __('1 year') },
      { days: 0, label: __('No expiry') }
    ];
    const self = {
      modalEl: null,
      bodyEl: null,
      tokens: [],
      all: false,
      canManageAll: false,
      created: null,
      loading: false,
      button: function () {
        const button = crel('button', { class: 'text-button admin-reports-button', type: 'button' },
          crel('i', { class: 'fas fa-key' }), ' ', __('API tokens'));
        button.addEventListener('click', () => self.open());
        return button;
      },
      open: function () {
        self.created = null;
        self.bodyEl = crel('div', { class: 'admin-reports admin-tokens' });
        self.modalEl = admin.modal.buildDom(crel('h2', { class: 'modal-title' }, __('API tokens')), self.bodyEl);
        self.modalEl.classList.add('admin-reports-modal');
        admin.modal.show(self.modalEl, { closeExisting: true }).on($.modal.AFTER_CLOSE, function () {
          self.modalEl = null;
          self.bodyEl = null;
          self.created = null;
        });
        self.fetch();
      },
      deinit: function () {
        if (self.modalEl) admin.modal.closeAll();
        self.modalEl = null;
        self.bodyEl = null;
        self.created = null;
      },
      fetch: function () {
        self.loading = true;
        self.render();
        $.getJSON('/admin/tokens', self.all ? { all: 1 } : {}).done(function (data) {
          self.tokens = data.tokens || [];
          self.canManageAll = !!data.canManageAll;
        }).fail(function () {
          self.tokens = null;
        }).always(function () {
          self.loading = false;
          self.render();
        });
      },
      fail: function (xhr) {
        admin.modal.showText(xhr.responseText || __('Something went wrong! Perhaps insufficient permissions?'), { modalOpts: { closeExisting: false } });
      },
      create: function (name, days) {
        $.post('/admin/tokens/create', { name, days }).done(function (data) {
          self.created = data;
          self.fetch();
        }).fail(self.fail);
      },
      revoke: function (token) {
        $.post('/admin/tokens/revoke', { id: token.id }).done(function () {
          if (self.created && self.created.info && self.created.info.id === token.id) self.created = null;
          self.fetch();
        }).fail(self.fail);
      },
      formatTime: function (seconds) {
        if (!seconds) return '';
        return new Date(seconds * 1000).toLocaleString('pl-PL', {
          timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });
      },
      createForm: function () {
        const name = crel('input', { type: 'text', class: 'admin-tokens-name', maxlength: '60', placeholder: __('Name, e.g. laptop') });
        name.addEventListener('keydown', e => e.stopPropagation());
        const days = crel('select', { class: 'admin-tokens-days' },
          DAY_OPTIONS.map(o => crel('option', { value: String(o.days) }, o.label)));
        const submit = crel('button', { class: 'text-button', type: 'submit' }, __('Create token'));
        const form = crel('form', { class: 'admin-tokens-create' }, name, days, submit);
        form.addEventListener('submit', e => {
          e.preventDefault();
          if (!name.value.trim()) {
            name.focus();
            return;
          }
          self.create(name.value.trim(), days.value);
        });
        return form;
      },
      createdBox: function () {
        const token = self.created.token;
        const field = crel('input', { type: 'text', class: 'admin-tokens-secret', readonly: 'readonly', value: token });
        field.addEventListener('focus', () => field.select());
        const copy = crel('button', { class: 'text-button', type: 'button' }, crel('i', { class: 'fas fa-copy' }), ' ', __('Copy'));
        copy.addEventListener('click', () => {
          field.select();
          (navigator.clipboard ? navigator.clipboard.writeText(token) : Promise.reject(new Error())).catch(() => document.execCommand('copy'));
          copy.textContent = __('Copied');
        });
        return crel('div', { class: 'admin-tokens-created' },
          crel('p', crel('strong', __('Copy the token now. It will not be shown again.'))),
          crel('div', { class: 'admin-tokens-secretrow' }, field, copy),
          crel('p', { class: 'admin-reports-muted' }, __('In a terminal: pixelki login, then paste the token.')));
      },
      row: function (t) {
        const status = t.revokedAt
          ? crel('span', { class: 'admin-reports-tag' }, __('revoked'))
          : (t.expiresAt && t.expiresAt * 1000 < Date.now() ? crel('span', { class: 'admin-reports-tag' }, __('expired')) : null);
        const revoke = crel('button', { class: 'text-button dangerous-button', type: 'button' }, __('Revoke'));
        revoke.addEventListener('click', () => {
          revoke.disabled = true;
          self.revoke(t);
        });
        return crel('tr',
          crel('td', crel('strong', t.name), status ? [' ', status] : null),
          self.all ? crel('td', t.owner) : null,
          crel('td', self.formatTime(t.createdAt)),
          crel('td', t.expiresAt ? self.formatTime(t.expiresAt) : __('never')),
          crel('td', t.lastUsedAt ? [self.formatTime(t.lastUsedAt), t.lastUsedIp ? ` (IP ${t.lastUsedIp})` : ''] : __('never')),
          crel('td', t.revokedAt ? null : revoke));
      },
      render: function () {
        if (!self.bodyEl) return;
        let list;
        if (self.tokens === null) {
          list = crel('p', { class: 'admin-reports-muted' }, __('Could not load the tokens.'));
        } else if (!self.tokens.length) {
          list = crel('p', { class: 'admin-reports-muted' }, self.loading ? __('Loading...') : __('No active tokens.'));
        } else {
          list = crel('table', { class: 'admin-reports-alts admin-tokens-list' },
            crel('thead', crel('tr',
              crel('th', __('Name')),
              self.all ? crel('th', __('Owner')) : null,
              crel('th', __('Created')),
              crel('th', __('Expires')),
              crel('th', __('Last used')),
              crel('th'))),
            crel('tbody', self.tokens.map(self.row)));
        }
        let allToggle = null;
        if (self.canManageAll) {
          const box = crel('input', { type: 'checkbox' });
          box.checked = self.all;
          box.addEventListener('change', () => {
            self.all = box.checked;
            self.fetch();
          });
          allToggle = crel('label', { class: 'admin-tokens-all' }, box, ' ', __('All staff'));
        }
        self.bodyEl.textContent = '';
        crel(self.bodyEl,
          crel('p', { class: 'admin-reports-muted' }, __('A token lets the pixelki terminal tool act as you, with your permissions, for mod actions only. Keep it secret and revoke it if it leaks.')),
          self.createForm(),
          self.created ? self.createdBox() : null,
          allToggle,
          list);
      }
    };
    return {
      button: self.button,
      deinit: self.deinit
    };
  })();
  // PLVTuber: IP bans. Staff ban the short IP code shown in reports and the same-IP list
  // (the real IP is never shown or typed). An account seen on a banned IP is banned until the
  // IP ban ends, its pixels from the last 48 h are rolled back and a report is filed.
  const ipBans = (function () {
    const DAY_OPTIONS = [
      { days: 7, label: __('7 days') },
      { days: 1, label: __('1 day') },
      { days: 30, label: __('30 days') },
      { days: 0, label: __('Until lifted') }
    ];
    const self = {
      modalEl: null,
      bodyEl: null,
      bans: [],
      canManage: false,
      loading: false,
      prefill: '',
      preview: null,
      button: function () {
        const button = crel('button', { class: 'text-button admin-reports-button', type: 'button' },
          crel('i', { class: 'fas fa-ban' }), ' ', __('IP bans'));
        button.addEventListener('click', () => self.open());
        return button;
      },
      codeLink: function (code) {
        if (!admin.user.hasPermission('ipbans.manage')) return code;
        const link = crel('button', { class: 'admin-reports-person', type: 'button', title: __('Ban this IP') }, code);
        link.addEventListener('click', () => self.open(code));
        return link;
      },
      open: function (code) {
        self.prefill = code || '';
        self.preview = null;
        self.bodyEl = crel('div', { class: 'admin-reports admin-tokens admin-ipbans' });
        self.modalEl = admin.modal.buildDom(crel('h2', { class: 'modal-title' }, __('IP bans')), self.bodyEl);
        self.modalEl.classList.add('admin-reports-modal');
        admin.modal.show(self.modalEl, { closeExisting: true }).on($.modal.AFTER_CLOSE, function () {
          self.modalEl = null;
          self.bodyEl = null;
        });
        self.fetch();
        if (self.prefill) self.loadPreview(self.prefill);
      },
      deinit: function () {
        if (self.modalEl) admin.modal.closeAll();
        self.modalEl = null;
        self.bodyEl = null;
      },
      fail: function (xhr) {
        admin.modal.showText(xhr.responseText || __('Something went wrong! Perhaps insufficient permissions?'), { modalOpts: { closeExisting: false } });
      },
      fetch: function () {
        self.loading = true;
        self.render();
        $.getJSON('/admin/ipbans').done(function (data) {
          self.bans = data.bans || [];
          self.canManage = !!data.canManage;
        }).fail(function () {
          self.bans = null;
        }).always(function () {
          self.loading = false;
          self.render();
        });
      },
      loadPreview: function (code) {
        $.getJSON('/admin/ipbans/accounts', { code }).done(function (data) {
          self.preview = data;
          self.render();
        }).fail(function () {
          self.preview = { code, accounts: [] };
          self.render();
        });
      },
      formatTime: function (seconds) {
        if (!seconds) return '';
        return new Date(seconds * 1000).toLocaleString('pl-PL', {
          timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });
      },
      createForm: function () {
        const code = crel('input', { type: 'text', class: 'admin-tokens-name', maxlength: '8', placeholder: __('IP code, e.g. 1a2b3c4d'), value: self.prefill });
        const reason = crel('input', { type: 'text', class: 'admin-tokens-name', maxlength: '200', placeholder: __('Reason (required)') });
        [code, reason].forEach(el => el.addEventListener('keydown', e => e.stopPropagation()));
        code.addEventListener('change', () => {
          self.prefill = code.value.trim().toLowerCase();
          if (/^[0-9a-f]{8}$/.test(self.prefill)) self.loadPreview(self.prefill);
        });
        const days = crel('select', { class: 'admin-tokens-days' },
          DAY_OPTIONS.map(o => crel('option', { value: String(o.days) }, o.label)));
        const submit = crel('button', { class: 'text-button dangerous-button', type: 'submit' }, __('Ban IP'));
        const form = crel('form', { class: 'admin-tokens-create' }, code, days, reason, submit);
        form.addEventListener('submit', e => {
          e.preventDefault();
          if (!code.value.trim()) return code.focus();
          if (!reason.value.trim()) return reason.focus();
          submit.disabled = true;
          $.post('/admin/ipbans/add', { code: code.value.trim(), days: days.value, reason: reason.value.trim() }).done(function () {
            self.prefill = '';
            self.preview = null;
            self.fetch();
          }).fail(function (xhr) {
            submit.disabled = false;
            self.fail(xhr);
          });
        });
        return form;
      },
      previewBox: function () {
        const p = self.preview;
        if (!p || p.code !== self.prefill) return null;
        return crel('p', { class: 'admin-reports-muted' }, p.accounts.length
          ? __('Accounts that used this IP:') + ' ' + p.accounts.join(', ')
          : __('No player account has used this IP code.'));
      },
      row: function (b) {
        let status;
        if (b.active) {
          status = crel('span', { class: 'admin-reports-tag danger' }, __('active'));
        } else {
          status = crel('span', { class: 'admin-reports-tag' }, b.liftedAt ? __('lifted') : __('expired'));
        }
        const lift = crel('button', { class: 'text-button', type: 'button' }, __('Lift'));
        lift.addEventListener('click', () => {
          lift.disabled = true;
          $.post('/admin/ipbans/lift', { id: b.id }).done(() => self.fetch()).fail(function (xhr) {
            lift.disabled = false;
            self.fail(xhr);
          });
        });
        return crel('tr',
          crel('td', crel('strong', b.code), ' ', status),
          crel('td', b.reason),
          crel('td', b.createdBy || '?', crel('br'), crel('span', { class: 'admin-reports-muted' }, self.formatTime(b.createdAt))),
          crel('td', b.liftedAt
            ? [__('lifted') + ' ' + self.formatTime(b.liftedAt), b.liftedBy ? ` (${b.liftedBy})` : '']
            : (b.expiresAt ? self.formatTime(b.expiresAt) : __('until lifted'))),
          crel('td', b.caught.length ? b.caught.join(', ') : '-'),
          crel('td', b.active && self.canManage ? lift : null));
      },
      render: function () {
        if (!self.bodyEl) return;
        let list;
        if (self.bans === null) {
          list = crel('p', { class: 'admin-reports-muted' }, __('Could not load the IP bans.'));
        } else if (!self.bans.length) {
          list = crel('p', { class: 'admin-reports-muted' }, self.loading ? __('Loading...') : __('No IP bans.'));
        } else {
          list = crel('table', { class: 'admin-reports-alts admin-tokens-list' },
            crel('thead', crel('tr',
              crel('th', __('IP')),
              crel('th', __('Reason')),
              crel('th', __('Banned by')),
              crel('th', __('Until')),
              crel('th', __('Accounts caught')),
              crel('th'))),
            crel('tbody', self.bans.map(self.row)));
        }
        self.bodyEl.textContent = '';
        crel(self.bodyEl,
          crel('p', { class: 'admin-reports-muted' }, __('Any account that connects from a banned IP is banned until the IP ban ends, its pixels from the last 48 hours are rolled back and a report is filed. Staff accounts are never affected. Lifting an IP ban does not unban the accounts it caught.')),
          self.canManage ? self.createForm() : null,
          self.canManage ? self.previewBox() : null,
          list);
      }
    };
    return {
      button: self.button,
      codeLink: self.codeLink,
      open: self.open,
      deinit: self.deinit
    };
  })();
  // PLVTuber: shared templates (#tpl= links). There is no review: players share as they like, and
  // staff look through what was shared lately and take a link down when it is abused (the author
  // is told why; ban them as for anything else).
  const templates = (function () {
    const TABS = [
      { status: 'active', label: () => __('Shared') },
      { status: 'hidden', label: () => __('Taken down') }
    ];
    const self = {
      modalEl: null,
      bodyEl: null,
      status: 'active',
      list: [],
      counts: {},
      loading: false,
      button: function () {
        const button = crel('button', { class: 'text-button admin-reports-button', type: 'button' },
          crel('i', { class: 'fas fa-images' }), ' ', __('Templates'));
        button.addEventListener('click', () => self.open());
        return button;
      },
      open: function () {
        self.bodyEl = crel('div', { class: 'admin-reports admin-templates' });
        self.modalEl = admin.modal.buildDom(crel('h2', { class: 'modal-title' }, __('Shared templates')), self.bodyEl);
        self.modalEl.classList.add('admin-reports-modal');
        admin.modal.show(self.modalEl, { closeExisting: true }).on($.modal.AFTER_CLOSE, function () {
          self.modalEl = null;
          self.bodyEl = null;
        });
        self.fetch();
      },
      deinit: function () {
        if (self.modalEl) admin.modal.closeAll();
        self.modalEl = null;
        self.bodyEl = null;
      },
      fail: function (xhr) {
        admin.modal.showText(xhr.responseText || __('Something went wrong! Perhaps insufficient permissions?'), { modalOpts: { closeExisting: false } });
      },
      fetch: function () {
        self.loading = true;
        self.render();
        $.getJSON('/admin/templates', { status: self.status }).done(function (data) {
          self.list = data.templates || [];
          self.counts = data.counts || {};
        }).fail(function () {
          self.list = null;
        }).always(function () {
          self.loading = false;
          self.render();
        });
      },
      formatTime: function (seconds) {
        if (!seconds) return '';
        return new Date(seconds * 1000).toLocaleString('pl-PL', {
          timeZone: 'Europe/Warsaw', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });
      },
      act: function (action, t, reason, button) {
        button.disabled = true;
        $.post('/admin/templates/' + action, { id: t.id, reason: reason || '' }).done(function () {
          self.fetch();
        }).fail(function (xhr) {
          button.disabled = false;
          self.fail(xhr);
        });
      },
      takeDown: function (t, button) {
        // a reason the author will read; one line
        const input = crel('input', { type: 'text', class: 'admin-tokens-name', maxlength: '200', placeholder: __('Reason (the author sees it)') });
        input.addEventListener('keydown', e => e.stopPropagation());
        const go = crel('button', { class: 'text-button dangerous-button', type: 'submit' }, __('Take down'));
        const form = crel('form', { class: 'admin-tokens-create' }, input, go);
        form.addEventListener('submit', e => {
          e.preventDefault();
          if (!input.value.trim()) return input.focus();
          self.act('hide', t, input.value.trim(), go);
        });
        button.replaceWith(form);
        input.focus();
      },
      showOnCanvas: function (t) {
        if (!admin.template || !admin.template.usePublished) return;
        admin.modal.closeAll();
        admin.template.usePublished(t, {}, true);
      },
      row: function (t) {
        const show = crel('button', { class: 'text-button', type: 'button' }, __('Show on canvas'));
        show.addEventListener('click', () => self.showOnCanvas(t));
        const actions = [show];
        if (t.status === 'active') {
          const hide = crel('button', { class: 'text-button dangerous-button', type: 'button' }, __('Take down'));
          hide.addEventListener('click', () => self.takeDown(t, hide));
          actions.push(hide);
        } else {
          const restore = crel('button', { class: 'text-button', type: 'button' }, __('Restore'));
          restore.addEventListener('click', () => self.act('restore', t, '', restore));
          actions.push(restore);
        }
        const shown = t.width > 0 ? t.width : t.imageWidth;
        return crel('tr',
          crel('td', crel('a', { href: t.image, target: '_blank', rel: 'noopener', class: 'admin-templates-thumb', title: __('Open the image') },
            crel('img', { src: t.image, alt: '' }))),
          crel('td',
            crel('strong', t.title), crel('br'),
            crel('span', { class: 'admin-reports-muted' },
              `${t.imageWidth} × ${t.imageHeight} px, ${__('shown at')} ${shown} px, (${t.x}, ${t.y})`)),
          crel('td', t.author, crel('br'), crel('span', { class: 'admin-reports-muted' }, self.formatTime(t.createdAt))),
          t.status === 'hidden'
            ? crel('td', t.reason || '', crel('br'), crel('span', { class: 'admin-reports-muted' }, (t.hiddenBy || '') + ' ' + self.formatTime(t.hiddenAt)))
            : null,
          crel('td', crel('div', { class: 'admin-templates-actions' }, actions)));
      },
      render: function () {
        if (!self.bodyEl) return;
        const tabs = crel('div', { class: 'admin-templates-tabs' }, TABS.map(tab => {
          const n = self.counts[tab.status];
          const b = crel('button', { class: 'text-button' + (tab.status === self.status ? ' active' : ''), type: 'button' },
            tab.label() + (n ? ` (${n})` : ''));
          b.addEventListener('click', () => {
            self.status = tab.status;
            self.fetch();
          });
          return b;
        }));
        let list;
        if (self.list === null) {
          list = crel('p', { class: 'admin-reports-muted' }, __('Could not load the templates.'));
        } else if (!self.list.length) {
          list = crel('p', { class: 'admin-reports-muted' }, self.loading ? __('Loading...') : __('Nothing here.'));
        } else {
          list = crel('table', { class: 'admin-reports-alts admin-templates-list' },
            crel('thead', crel('tr',
              crel('th', __('Image')),
              crel('th', __('Template')),
              crel('th', __('Author')),
              self.status === 'hidden' ? crel('th', __('Taken down')) : null,
              crel('th'))),
            crel('tbody', self.list.map(self.row)));
        }
        self.bodyEl.textContent = '';
        crel(self.bodyEl,
          crel('p', { class: 'admin-reports-muted' }, __('Templates players shared as files from their computer, newest first. Links work at once, nothing is reviewed. Take a link down when it is abused: it stops opening and the author is told why.')),
          tabs,
          list);
      }
    };
    return {
      button: self.button,
      deinit: self.deinit
    };
  })();
  const panel = (function () {
    const self = {
      elements: {
        panel: $('<div>')
      },
      init: function () {
        self.elements.panel.hide().addClass('admin bubble').append(
          // translator: Moderator panel label
          $('<h2>').text(__('MOD')),
          $('<div>').append(
            admin.user.hasPermission('reports.view') ? reports.button() : '',
            admin.user.hasPermission('reports.view') ? ipBans.button() : '',
            admin.user.hasPermission('templates.moderate') ? templates.button() : '',
            admin.user.hasPermission('apitokens.use') ? apiTokens.button() : '',
            // first do the checkboxes
            $.map(
              [
                {
                  text: __('Ignore cooldown'),
                  onChange: function () {
                    admin.socket.send({ type: 'admin_placement_overrides', ignoreCooldown: this.checked });
                  },
                  checkState: admin.user.placementOverrides.ignoreCooldown,
                  disabled: !(admin.user.hasPermission('board.cooldown.override') || admin.user.hasPermission('board.cooldown.ignore'))
                },
                {
                  text: __('Place any color'),
                  onChange: function () {
                    admin.socket.send({ type: 'admin_placement_overrides', canPlaceAnyColor: this.checked });
                  },
                  checkState: admin.user.placementOverrides.canPlaceAnyColor,
                  disabled: !admin.user.hasPermission('board.palette.all')
                },
                {
                  text: __('Ignore placemap'),
                  onChange: function () {
                    admin.socket.send({ type: 'admin_placement_overrides', ignorePlacemap: this.checked });
                  },
                  checkState: admin.user.placementOverrides.ignorePlacemap,
                  disabled: !admin.user.hasPermission('board.placemap.ignore')
                }
              ],
              function (cbox) {
                return $('<label>').append(
                  $('<input>').attr('type', 'checkbox').prop('checked', !!cbox.checkState).prop('disabled', !!cbox.disabled).change(cbox.onChange), $('<span class="label-text">').text(cbox.text)
                );
              }
            ),
            // next do the text input
            $.map([
              [__('Ban user (24h)'), ban.ban_24h],
              [__('Unban user'), checkUser.popUnban],
              [__('Check user'), checkUser.check]
            ], function (o) {
              return $('<input>').attr({
                type: 'text',
                placeholder: o[0]
              }).on('keydown', function (evt) {
                if (evt.which === 13) {
                  o[1](this.value);
                  this.value = '';
                }
                evt.stopPropagation();
              });
            })
          )
        ).appendTo($('#ui-top')).fadeIn(200);
      },
      deinint: function () {
        self.elements.panel.remove();
      }
    };
    return {
      init: self.init,
      deinit: self.deinint
    };
  })();
  const lookup = (function () {
    const self = {
      elements: {
        lookup: $('#lookup')
      },
      /**
       * Register hooks for admin-specific lookups.
       */
      init: function () {
        App.lookup.replaceHook('username', {
          get: data => data.username
            ? crel('span', crel('a', {
              href: `https://admin.${location.host}/userinfo/${data.username}`,
              target: '_blank'
            }, data.username), ' (', crel('a', {
              href: `/profile/${data.username}`,
              target: '_blank'
            }, __('profile')), ')')
            : null
        });
        App.lookup.registerHook({
          id: 'logins',
          name: __('Logins'),
          sensitive: true,
          get: data => data.allLogins
            ? userLogins(data.allLogins)
            : null
        }, {
          id: 'user_agent',
          name: __('User Agent'),
          sensitive: true,
          get: data => $('<div>').text(data.userAgent)
        }, {
          id: 'alert',
          name: __('Send Alert'),
          sensitive: true,
          get: data => sendAlert(data.username)
        }, {
          id: 'admin_actions',
          name: __('Mod Actions'),
          sensitive: true,
          get: data => $('<span>').append(
            genButton(__('Ban (24h)')).click(() => {
              ban.ban_24h(data.username, function () {
                self.elements.lookup.fadeOut(200);
              });
            }),
            genButton(__('More...')).click(() => {
              checkUser.check(data.username);
              self.elements.lookup.fadeOut(200);
            })
          )
        });
      },
      /**
       * Unregister hooks for admin-specific lookups.
       */
      deinit: function () {
        App.lookup.unregisterHook('login');
        App.lookup.unregisterHook('user_agent');
        App.lookup.unregisterHook('day_ban');
        App.lookup.unregisterHook('more');
      }
    };
    return {
      init: self.init,
      deinit: self.deinit
    };
  })();
  window.initAdmin = function (_admin, cb) {
    admin = _admin;
    ban.init();
    style.init();
    checkUser.init();
    if (admin.user.hasPermission('reports.view')) reports.init();
    panel.init();
    lookup.init();
    if (cb && (typeof cb === 'function')) {
      // eslint-disable-next-line standard/no-callback-literal
      cb({ ban, style, checkUser, panel, lookup, reports });
    }
  };
  window.deInitAdmin = function () {
    ban.deinit();
    style.deinit();
    checkUser.deinit();
    reports.deinit();
    apiTokens.deinit();
    ipBans.deinit();
    templates.deinit();
    panel.deinit();
    lookup.deinit();
  };
})();
