const { ls } = require('./storage');
const { socket } = require('./socket');
const { modal } = require('./modal');
const { place } = require('./place');
const { chat } = require('./chat');
const { lookup } = require('./lookup');
const { ban } = require('./ban');

const { analytics } = require('./helpers');

// this holds user stuff / info
const user = (function() {
  const self = {
    instaban: false,
    elements: {
      users: $('#online-count-value'),
      userInfo: $('#user-info'),
      pixelCounts: $('.pixel-counts'),
      currentPixelCount: $('#current-pixel-count'),
      alltimePixelCount: $('#alltime-pixel-count'),
      loginOverlay: $('#login-overlay'),
      signInWith: $('#sign-in-with'),
      legal: $('#legal'),
      userMessage: $('#user-message'),
      prompt: $('#prompt'),
      signup: $('#signup'),
      visibleAccounts: $('#connected-account-visible-list'),
      visibleAccountsError: $('#set-account-visible-error')
    },
    roles: [],
    pendingSignupToken: null,
    loggedIn: false,
    username: '',
    placementOverrides: null,
    chatNameColor: 0,
    getRoles: () => self.roles,
    isStaff: () => self.hasPermission('user.admin'),
    isDonator: () => self.hasPermission('user.donator'),
    getPermissions: () => {
      let perms = [];
      self.roles.flatMap(function loop(node) {
        if (node.inherits.length > 0) {
          perms.push(...node.permissions);
          return node.inherits.flatMap(loop);
        } else {
          perms.push(node.permissions);
        }
      });
      // NOTE: Slightly hacky fix for arrays showing up in permissions
      perms = perms.flatMap(permissions => permissions);
      return [...new Set(perms)];
    },
    hasPermission: node => self.getPermissions().includes(node),
    getUsername: () => self.username,
    getPixelCount: () => self.pixelCount,
    getPixelCountAllTime: () => self.pixelCountAllTime,
    signin: function() {
      const data = ls.get('auth_respond');
      if (!data) {
        return;
      }
      ls.remove('auth_respond');
      if (data.signup) {
        self.pendingSignupToken = data.token;
        self.elements.signup.fadeIn(200);
      } else {
        socket.reconnectSocket();
      }
      self.elements.prompt.fadeOut(200);
    },
    /**
     * Inside the plvtuber.pl iframe the canvas cannot sign in by itself: login.plvtuber.pl
     * refuses to be framed and cuts popups off (Cross-Origin-Opener-Policy). So the frame hides
     * its own login and tells the page around it whether it is signed in; plvtuber.pl shows the
     * login bar under the canvas and signs in through the whole tab (/signin?return=...).
     */
    _initEmbedded: function() {
      if (window.self === window.top) return;
      document.documentElement.classList.add('embedded');
      // Only a yes/no goes out, so any parent may read it.
      const report = (signedIn) => window.parent.postMessage({ type: 'pixelki-auth', signedIn: signedIn === true }, '*');
      $(window).on('pxls:user:loginState', (evt, signedIn) => report(signedIn));
      fetch('/whoami', { credentials: 'same-origin', cache: 'no-store' })
        .then(res => res.json())
        .then(who => report(!!who && who.id !== -1))
        .catch(() => {});
    },
    isLoggedIn: function() {
      return self.loggedIn;
    },
    webinit: function(data) {
      self._initEmbedded();
      if (data.legal && data.legal.termsUrl) {
        self.elements.legal.html(__('By logging in or registering, you agree to the <a href="{0}" target="_blank">terms of use</a> and <a href="{1}" target="_blank">privacy policy</a>.')
          .replace('{0}', data.legal.termsUrl)
          .replace('{1}', data.legal.privacyUrl));
      }
    },
    wsinit: function() {
      if (ls.get('auth_proceed')) {
        // we need to authenticate...
        ls.remove('auth_proceed');
        self.signin();
      }
    },
    doSignOut: function() {
      return fetch('/logout').then(() => {
        self.elements.userInfo.fadeOut(200);
        self.elements.pixelCounts.fadeOut(200);
        self.elements.userMessage.fadeOut(200);
        self.elements.loginOverlay.fadeIn(200);
        if (window.deInitAdmin) {
          window.deInitAdmin();
        }
        self.loggedIn = false;
        $('#profile-button').hide();
        $(window).trigger('pxls:user:loginState', [false]);
        socket.reconnectSocket();
      });
    },
    init: function(instaban) {
      self.instaban = instaban;
      self.elements.userMessage.hide();
      self.elements.signup.hide();
      self.elements.signup.find('input').keydown(function(evt) {
        evt.stopPropagation();
        if (evt.key === 'Enter' || evt.which === 13) {
          self.doSignup();
        }
      });
      self.elements.signup.find('#signup-button').click(self.doSignup);
      $.get('/users', data => {
        self.elements.users.text(data.count).fadeIn(200);
      }).fail(function(e) {
        console.error('Error fetching /users: ', e);
        self.elements.users.text(NaN).fadeIn(200);
      });
      self.elements.pixelCounts.hide();
      self.elements.userInfo.hide();
      self.elements.userInfo.find('.logout').click(function(evt) {
        evt.preventDefault();

        modal.show(modal.buildDom(
          crel('h2', { class: 'modal-title' }, __('Sign Out')),
          crel('div',
            crel('p', __('Are you sure you want to sign out?')),
            crel('div', { class: 'buttons' },
              crel('button', {
                class: 'dangerous-button text-button',
                onclick: () => self.doSignOut().then(() => modal.closeAll())
              }, __('Yes')),
              crel('button', {
                class: 'text-button',
                onclick: () => modal.closeAll()
              }, __('No'))
            )
          )
        ));
      });
      $(window).bind('storage', function(evt) {
        if (evt.originalEvent.key === 'auth') {
          ls.remove('auth');
          self.signin();
        }
      });
      socket.on('users', function(data) {
        self.elements.users.text(data.count);
      });
      socket.on('userinfo', function(data) {
        let isBanned = false;
        const banelem = crel('div', { class: 'ban-alert-content' });
        // PLVTuber: a ban notice that is still open when new account data arrives
        const banNoticeWasOpen = !!(self.banNoticeEl && document.body.contains(self.banNoticeEl));
        self.clearBanTimer();
        self.username = data.username;
        self.loggedIn = true;
        self.pixelCount = data.pixelCount;
        self.pixelCountAllTime = data.pixelCountAllTime;
        self.updatePixelCountElements();
        self.elements.pixelCounts.fadeIn(200);
        self.placementOverrides = data.placementOverrides;
        place.togglePaletteSpecialColors(data.placementOverrides.canPlaceAnyColor);
        self.chatNameColor = data.chatNameColor;
        chat.updateSelectedNameColor(data.chatNameColor);
        self.roles = data.roles;
        self.updateAccountSettings(data.allLogins);
        $('#profile-button').attr('href', `/profile/${data.username}`).show();
        $(window).trigger('pxls:user:loginState', [true]);
        self.renameRequested = data.renameRequested;
        self.elements.loginOverlay.fadeOut(200);
        self.elements.userInfo.find('span#username').html(crel('a', {
          href: `/profile/${data.username}`,
          target: '_blank',
          title: __('My Profile')
        }, data.username).outerHTML);
        if (data.method === 'ip') {
          self.elements.userInfo.hide();
        } else {
          self.elements.userInfo.fadeIn(200);
        }

        if (data.banExpiry === 0) {
          isBanned = true;
          crel(banelem, crel('p', __('You are permanently banned.')));
        } else if (data.banned === true) {
          isBanned = true;
          const timestamp = new Date(data.banExpiry).toLocaleString(document.documentElement.lang || undefined, {
            day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
          });
          crel(banelem, crel('p', __(`You are temporarily banned and will not be allowed to place until ${timestamp}`)));
          // PLVTuber: time left, kept up to date; the notice closes by itself when it runs out
          const timeLeft = crel('p', { class: 'ban-time-left' });
          crel(banelem, timeLeft);
          self.startBanTimer(data.banExpiry, timeLeft);
        } else if (self.isStaff()) {
          if (window.deInitAdmin) {
            window.deInitAdmin();
          }

          let scriptName = 'admin';

          const langcode = document.documentElement.lang;
          if (langcode !== 'en') {
            scriptName += '_' + langcode;
          }

          $.getScript(`admin/${scriptName}.js`).done(function() {
            window.initAdmin({
              socket: socket,
              user: user,
              modal: modal,
              lookup: lookup,
              chat: chat,
              // PLVTuber: the template review dialog shows a template on the canvas
              template: require('./template').template
            }, admin => { self.admin = admin; });
          });
        } else if (window.deInitAdmin) {
          window.deInitAdmin();
        }
        if (isBanned) {
          self.elements.userMessage.empty().show().text(__('You can contact us using one of the links in the info menu.')).fadeIn(200);
          if (data.banRollback > 0) {
            const rollback = self.formatDuration(data.banRollback);
            crel(banelem, crel('p', __(`Your pixels placed shortly before the ban were undone (last ${rollback}).`)));
          }
          crel(banelem,
            crel('p', __('If you think this was an error, please contact us using one of the links in the info tab.')),
            crel('p', __('Ban reason:')),
            crel('p', data.banReason || '-')
          );
          self.banNoticeEl = modal.buildDom(
            crel('h2', __('Account blocked')),
            banelem
          );
          modal.show(self.banNoticeEl, { escapeClose: false, clickClose: false });
          if (window.deInitAdmin) {
            window.deInitAdmin();
          }
        } else if (banNoticeWasOpen) {
          // PLVTuber: a moderator lifted the ban while the notice was open
          self.endBan(__('Your ban was lifted. You can place pixels again.'));
        } else if (data.renameRequested) {
          self.showRenameRequest();
        } else {
          self.elements.userMessage.hide();
        }
        chat.updateCanvasBanState(isBanned);

        if (self.instaban) ban.shadow('App existed beforehand');

        analytics('send', 'event', 'Auth', 'Login', data.method);
      });
      socket.on('pixelCounts', function(data) {
        self.pixelCount = data.pixelCount;
        self.pixelCountAllTime = data.pixelCountAllTime;

        self.updatePixelCountElements();

        // For userscripts.
        $(window).trigger('pxls:pixelCounts:update', Object.assign({}, data));
      });
      socket.on('admin_placement_overrides', function(data) {
        self.placementOverrides = data.placementOverrides;
      });
      socket.on('rename', function(e) {
        if (e.requested === true) {
          self.showRenameRequest();
        } else {
          self.hideRenameRequest();
        }
      });
      socket.on('rename_success', e => {
        self.username = e.newName;
        self.elements.userInfo.find('#username > a').text(e.newName);
      });
    },
    _handleRenameSubmit: function(event) {
      event.preventDefault();
      const input = this.querySelector('.rename-input');
      const btn = this.querySelector('.rename-submit');
      const err = this.querySelector('.rename-error');
      if (!input || !input.value || !btn || !err) return console.error('Missing one or more variables from querySelector. input: %o, btn: %o, err: %o', input, btn, err);
      input.disabled = btn.disabled = true;
      $.post('/execNameChange', { newName: input.value.trim() }, function() {
        self.renameRequested = false;
        self.hideRenameRequest();
        modal.closeAll();
      }).fail(function(xhrObj) {
        let resp = __('An unknown error occurred. Please contact staff on discord');
        if (xhrObj.responseJSON) {
          resp = xhrObj.responseJSON.details || resp;
        } else if (xhrObj.responseText) {
          try {
            resp = JSON.parse(xhrObj.responseText).details;
          } catch (ignored) {
          }
        }
        err.style.display = null;
        err.innerHTML = resp;
      }).always(function() {
        input.disabled = btn.disabled = false;
      });
    },
    _handleRenameClick: function(event) {
      const renamePopup = crel('form', { onsubmit: self._handleRenameSubmit, style: 'max-width: 40em' },
        crel('p', __('You may now change your username.')),
        crel('p', __('If you just signed up, this is because your preferred name was taken already. You have been assigned a new username with a number added to your desired username. You may enter that username to keep it.')),
        crel('p', __('If you did not immediately get this message on signing up and did not request a rename manually, then your username breaks our rules. Please choose a new one.')),
        crel('p', __('If you disagree, please contact us on Discord (link in the info panel).')),
        crel('label', __('New Username:') + ' ',
          crel('input', {
            type: 'text',
            class: 'rename-input',
            required: 'true',
            onkeydown: e => e.stopPropagation()
          })
        ),
        crel('p', {
          style: 'display: none; font-weight: bold; color: #f00; font-size: .9rem;',
          class: 'rename-error'
        }, ''),
        crel('div', { style: 'text-align: right' },
          crel('button', { class: 'text-button', onclick: () => modal.closeAll() }, __('Not now')),
          crel('button', { class: 'rename-submit text-button', type: 'submit' }, __('Change'))
        )
      );
      modal.show(modal.buildDom(
        crel('h2', { class: 'modal-title' }, __('Rename Requested')),
        renamePopup
      ));
    },
    // PLVTuber: ban notice helpers -------------------------------------------------------
    banNoticeEl: null,
    banTimer: 0,
    /** "2 dni 3 godz.", "5 godz. 12 min", "4 min", "niecała minuta" (via translations) */
    formatDuration: function(seconds) {
      seconds = Math.max(0, Math.round(seconds));
      if (seconds < 60) return __('less than a minute');
      // round up to whole minutes first, so 1 h 59 min 30 s reads "2 godz.", never "1 godz."
      const total = Math.ceil(seconds / 60);
      const days = Math.floor(total / 1440);
      const hours = Math.floor((total % 1440) / 60);
      const minutes = total % 60;
      const parts = [];
      if (days) parts.push(`${days} ${days === 1 ? __('day') : __('days')}`);
      if (hours) parts.push(`${hours} ${__('hr')}`);
      if (!days && minutes) parts.push(`${minutes} ${__('min')}`);
      return parts.join(' ');
    },
    clearBanTimer: function() {
      if (self.banTimer) clearInterval(self.banTimer);
      self.banTimer = 0;
    },
    startBanTimer: function(expiry, element) {
      const tick = () => {
        const left = expiry - Date.now();
        // a little past the end, so the server agrees the ban is over
        if (left <= -2000) {
          self.clearBanTimer();
          self.endBan(__('Your ban has ended. You can place pixels again.'));
          return;
        }
        element.textContent = __('Time left:') + ' ' + self.formatDuration(Math.max(0, left) / 1000);
      };
      tick();
      self.banTimer = setInterval(tick, 15000);
      // the last minute: check every second so the notice closes on time
      const finalStretch = expiry - Date.now() - 60000;
      if (finalStretch < 2147483647) {
        setTimeout(() => {
          if (!self.banTimer) return;
          clearInterval(self.banTimer);
          self.banTimer = setInterval(tick, 1000);
        }, Math.max(0, finalStretch));
      }
    },
    endBan: function(message) {
      self.clearBanTimer();
      if (self.banNoticeEl && document.body.contains(self.banNoticeEl)) modal.closeAll();
      self.banNoticeEl = null;
      self.elements.userMessage.hide();
      chat.updateCanvasBanState(false);
      new SLIDEIN.Slidein(message, 'check-circle').show().closeAfter(10000);
    },
    showRenameRequest: () => {
      self.elements.userMessage.empty().show().append(
        crel('span', __('You must change your username.') + ' ',
          crel('span', {
            style: 'cursor: pointer; text-decoration: underline;',
            onclick: self._handleRenameClick
          }, __('Click here to continue.'))
        )
      ).fadeIn(200);
    },
    hideRenameRequest: () => {
      self.elements.userMessage.fadeOut(200);
    },
    updatePixelCountElements: () => {
      self.elements.currentPixelCount.text(self.pixelCount.toLocaleString());
      self.elements.alltimePixelCount.text(self.pixelCountAllTime.toLocaleString());
    },
    updateAccountSettings: (logins) => {
      self.elements.visibleAccounts.empty();
      for (const { userName, userId, identityProvider, visible } of logins) {
        const accountSpecifier = `${identityProvider}:${userId}`;
        const checkbox = crel('input', {
          type: 'checkbox',
          onchange: (e) => self.setAccountVisible(accountSpecifier, e.target.checked)
        });
        checkbox.checked = visible;

        self.elements.visibleAccounts.append(crel('li',
          crel('label', { class: 'input-group' }, [
            checkbox,
            ' ',
            crel('span', { class: 'connected-account-service' }, identityProvider + ':'),
            ' ',
            crel('span', { class: 'connected-account-username' }, userName)
          ])
        ));
      }
    },
    setAccountVisible: (account, visible) => {
      $.post('/setLinkVisibility', { account, visible }).always(() => {
        self.elements.visibleAccountsError.empty();
      }).fail((r) => {
        let resp = __('An unknown error occurred. Please contact staff on discord');
        if (r.status === 403) {
          resp = __('You do not have permission to set account visibility.');
        }
        if (r.responseJSON) {
          resp = r.responseJSON.details || resp;
        } else if (r.responseText) {
          try {
            resp = JSON.parse(r.responseText).details;
          } catch (ignored) {}
        }
        self.elements.visibleAccountsError.append(resp);
      });
    }
  };
  return {
    init: self.init,
    getRoles: self.getRoles,
    isStaff: self.isStaff,
    isDonator: self.isDonator,
    getPermissions: self.getPermissions,
    hasPermission: self.hasPermission,
    getUsername: self.getUsername,
    getPixelCount: self.getPixelCount,
    getPixelCountAllTime: self.getPixelCountAllTime,
    webinit: self.webinit,
    wsinit: self.wsinit,
    isLoggedIn: self.isLoggedIn,
    renameRequested: self.renameRequested,
    showRenameRequest: self.showRenameRequest,
    hideRenameRequest: self.hideRenameRequest,
    getChatNameColor: () => self.chatNameColor,
    setChatNameColor: c => { self.chatNameColor = c; },
    get admin() {
      return self.admin || false;
    },
    get placementOverrides() {
      return self.placementOverrides;
    }
  };
})();

module.exports.user = user;
