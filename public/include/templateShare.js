// PLVTuber: the Templates panel. Sharing the template on the canvas is one button: "Copy link".
// A template from an image address is shared as it is; a file from the computer is uploaded first
// (pxls TemplatesHandler) and gets a short link (#tpl=CODE). There is no public list: a template
// reaches people through its link only. Below the button the player sees their own links, to copy
// again, move or delete. Staff take abused links down from the mod panel.
const { template } = require('./template');
const { modal } = require('./modal');
const { panels } = require('./panels');
let uiHelper;

module.exports.templateShare = (function() {
  const self = {
    elements: {
      body: document.querySelector('.panel[data-panel="templates"] .panel-body')
    },
    data: null,
    failed: false,
    stale: true,
    busy: false,
    init() {
      uiHelper = require('./uiHelper').uiHelper;
      if (!self.elements.body) return;
      $(window).on('pxls:panel:opened', (e, which) => {
        if (which !== 'templates') return;
        if (self.stale) self.fetch();
        else self.render();
      });
      // the template on the canvas changed: the "your template" box follows it
      $(window).on('pxls:template:updated', () => {
        if (self.isOpen()) self.renderSoon();
      });
      $(window).on('pxls:user:loginState', () => {
        self.stale = true;
        if (self.isOpen()) self.fetch();
      });
    },
    isOpen() {
      return panels.isOpen('templates');
    },
    renderSoon() {
      clearTimeout(self._renderTimer);
      self._renderTimer = setTimeout(self.render, 300);
    },
    fetch() {
      return fetch('/templates', { credentials: 'same-origin' }).then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }).then(data => {
        self.data = data;
        self.failed = false;
        self.stale = false;
      }).catch(() => {
        self.failed = true;
      }).finally(() => {
        self.render();
      });
    },
    request(method, url, body) {
      return fetch(url, {
        method,
        credentials: 'same-origin',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined
      }).then(r => {
        if (r.ok) return r.json();
        return r.text().then(text => {
          throw new Error(r.status === 429 && !text ? __('Too many attempts, try again in a few minutes.') : (text || `HTTP ${r.status}`));
        });
      });
    },

    // --- links ---------------------------------------------------------------------------------

    /** The short link of a shared template, at its saved position. */
    linkFor(t) {
      const w = t.width > 0 ? t.width : t.imageWidth;
      const h = Math.round(w * (t.imageHeight / Math.max(1, t.imageWidth)));
      const params = new URLSearchParams();
      params.set('x', String(Math.round(t.x + w / 2)));
      params.set('y', String(Math.round(t.y + h / 2)));
      params.set('scale', String(Math.max(1, Math.min(20, Math.round(400 / Math.max(w, h, 1))))));
      params.set('tpl', t.code);
      params.set('title', t.title);
      if (t.style && t.style !== 'source') params.set('style', t.style);
      return `${window.location.origin}/#${params.toString()}`;
    },
    copy(text, button) {
      const done = () => {
        uiHelper.toast(__('Link copied. Paste it in chat, on Discord or on stream.'));
        if (button) {
          const old = button.textContent;
          button.textContent = __('Copied!');
          setTimeout(() => { button.textContent = old; }, 2000);
        }
      };
      const fallback = () => {
        // no clipboard access (old browser, page in a frame): show the link to copy by hand
        const input = crel('input', { type: 'text', class: 'fullwidth', readonly: 'readonly', value: text });
        modal.show(modal.buildDom(
          crel('h2', { class: 'modal-title' }, __('Template link')),
          crel('div', crel('p', __('Copy this link:')), input)
        ));
        setTimeout(() => { input.focus(); input.select(); }, 50);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    },
    /**
     * "Copy link" for the template on the canvas. A file from the computer has no address
     * others can open, so it is uploaded first and the short link is copied.
     */
    copyCurrent(button) {
      const o = template.getOptions();
      if (!o.use || !o.url) {
        modal.showText(__('There is no template on the canvas.'));
        return;
      }
      const code = template.publishedCodeOf(o.url);
      if (code) {
        // a link of ours: copy it if it still opens; a deleted one is shared again from the image
        fetch(`/templates/${code}`, { credentials: 'same-origin' }).then(response => {
          if (response.ok) {
            self.copy(template.shareLink(), button);
          } else if (response.status === 404 && template.detachPublished(code)) {
            self.copyCurrent(button);
          } else {
            modal.showText(__('This template link no longer works. Add the image again and copy a new link.'));
          }
        }).catch(err => modal.showText(err.message));
        return;
      }
      if (!o.url.startsWith('data:')) {
        self.copy(template.shareLink(), button);
        return;
      }
      const d = self.data || {};
      if (!d.signedIn) {
        modal.showText(__('This template is a file from your computer. Sign in to share it as a link.'));
        return;
      }
      if (!d.canShare) {
        modal.showText(__('Your account cannot share templates.'));
        return;
      }
      const png = template.sourcePng();
      if (!png) {
        modal.showText(__('Could not read the template image.'));
        return;
      }
      const limits = d.limits || {};
      const bytes = Math.floor((png.length - png.indexOf(',') - 1) * 3 / 4);
      if (limits.imageBytes && bytes > limits.imageBytes) {
        modal.showText(__('The image file is too big to share (at most {n} KB). Use a smaller image, e.g. pixel art at 1 pixel per square.').replace('{n}', Math.floor(limits.imageBytes / 1024)));
        return;
      }
      if (self.busy) return;
      self.busy = true;
      if (button) button.disabled = true;
      self.request('POST', '/templates', {
        title: o.title || '',
        image: png,
        x: o.x,
        y: o.y,
        width: o.width,
        convertMode: o.convertMode,
        style: template.styleKey()
      }).then(t => {
        // the canvas now shows the stored copy, so the link and "Save position" match it
        template.usePublished(t, { x: o.x, y: o.y, width: o.width }, false);
        self.copy(self.linkFor(t), button);
        self.fetch();
      }).catch(err => {
        modal.showText(err.message);
      }).finally(() => {
        self.busy = false;
        if (button) button.disabled = false;
      });
    },

    // --- own links -----------------------------------------------------------------------------

    show(t) {
      template.usePublished(t, {}, true);
      if (window.innerWidth < 768) panels.close('templates');
    },
    savePosition(t, button) {
      const o = template.getOptions();
      button.disabled = true;
      self.request('POST', `/templates/${t.code}/move`, { x: o.x, y: o.y, width: o.width, style: template.styleKey() }).then(updated => {
        template.usePublished(updated, {}, false);
        uiHelper.toast(__('Position saved. The link opens the template there now.'));
        self.fetch();
      }).catch(err => {
        button.disabled = false;
        modal.showText(err.message);
      });
    },
    remove(t) {
      const yes = crel('button', { class: 'dangerous-button text-button', type: 'button' }, __('Delete'));
      const no = crel('button', { class: 'text-button', type: 'button' }, __('Cancel'));
      yes.addEventListener('click', () => {
        yes.disabled = true;
        self.request('POST', `/templates/${t.code}/delete`).then(() => {
          // the template on the canvas stays (as a file of this browser), ready for a new link
          template.detachPublished(t.code);
          modal.closeAll();
          uiHelper.toast(__('Link deleted.'));
          self.fetch();
        }).catch(err => {
          yes.disabled = false;
          modal.showText(err.message);
        });
      });
      no.addEventListener('click', () => modal.closeAll());
      modal.show(modal.buildDom(
        crel('h2', { class: 'modal-title' }, __('Delete link')),
        crel('div',
          crel('p', __('Delete the link to "{title}"? Anyone who has it will no longer be able to open it.').replace('{title}', t.title)),
          crel('div', { class: 'buttons' }, no, yes))
      ));
    },

    // --- rendering -----------------------------------------------------------------------------

    button(label, onClick, extra = {}) {
      const b = crel('button', Object.assign({ class: 'text-button', type: 'button' }, extra), label);
      b.addEventListener('click', () => onClick(b));
      return b;
    },
    card(t) {
      const o = template.getOptions();
      const onCanvas = o.use && template.publishedCodeOf(o.url) === t.code;
      const moved = onCanvas && (o.x !== t.x || o.y !== t.y || o.width !== t.width || template.styleKey() !== (t.style || 'source'));
      const hidden = t.status === 'hidden';
      const actions = [];
      if (!hidden) {
        actions.push(self.button(__('Show'), () => self.show(t), { title: __('Put this template on your canvas') }));
        actions.push(self.button(__('Copy link'), (b) => self.copy(self.linkFor(t), b)));
        if (moved) {
          actions.push(self.button(__('Save position'), (b) => self.savePosition(t, b), {
            title: __('The link will open the template where it is on your canvas now, in your template style')
          }));
        }
        actions.push(self.button(__('Delete'), () => self.remove(t)));
      }
      return crel('article', { class: 'plvtuber-template-card' + (onCanvas ? ' on-canvas' : '') },
        crel('div', { class: 'plvtuber-template-thumb' }, crel('img', { src: t.image, alt: '', loading: 'lazy' })),
        crel('div', { class: 'plvtuber-template-info' },
          crel('div', { class: 'plvtuber-template-title' }, t.title),
          crel('div', { class: 'plvtuber-template-meta' }, `(${t.x}, ${t.y})`),
          hidden ? crel('div', { class: 'plvtuber-template-status status-hidden' }, __('Taken down by moderators')) : null,
          hidden && t.reason ? crel('div', { class: 'plvtuber-template-reason' }, __('Reason:') + ' ' + t.reason) : null,
          actions.length ? crel('div', { class: 'plvtuber-template-actions' }, actions) : null));
    },
    currentBox() {
      const o = template.getOptions();
      const has = !!(o.use && o.url);
      let note;
      if (!has) {
        note = __('Choose an image from your device or paste a link to it. On a computer, Ctrl+V on the canvas or dropping an image onto it works too. Then copy the link and send it to others.');
      } else if (o.url.startsWith('data:')) {
        note = __('A file from your computer: copying the link uploads it, so others can open it.');
      } else {
        note = __('Copy the link and send it to others: it opens this template in the same place.');
      }
      return crel('section', { class: 'plvtuber-template-current' },
        crel('h4', __('Your template') + (has && o.title ? `: ${o.title}` : '')),
        crel('p', { class: 'text-muted' }, note),
        has ? crel('div', { class: 'plvtuber-template-actions' },
          self.button(__('Copy link'), (b) => self.copyCurrent(b), { class: 'text-button plvtuber-template-primary' })) : null,
        self.sourceForm(has));
    },
    /**
     * PLVTuber: sets the template without the keyboard or drag and drop (phones, tablets):
     * an image from the device, or a link to an image or to a template.
     * @param {boolean} has Whether a template is on the canvas already.
     */
    sourceForm(has) {
      const file = crel('input', { type: 'file', accept: 'image/png, image/jpeg, image/webp, image/gif', class: 'hidden' });
      file.addEventListener('change', () => {
        if (!file.files || !file.files[0]) return;
        uiHelper.handleFile(file);
        self.afterSource();
      });
      const link = crel('input', {
        type: 'url',
        inputmode: 'url',
        autocomplete: 'off',
        class: 'plvtuber-template-link',
        placeholder: __('Link to an image or a template'),
        'aria-label': __('Link to an image or a template')
      });
      const form = crel('form', { class: 'plvtuber-template-source' },
        crel('div', { class: 'plvtuber-template-actions' },
          self.button(has ? __('Choose another image') : __('Choose an image'), () => file.click()),
          file),
        crel('div', { class: 'plvtuber-template-link-row' },
          link,
          crel('button', { class: 'text-button', type: 'submit' }, __('Use'))));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = link.value.trim();
        if (!text) return;
        if (uiHelper.useTemplateLink(text)) self.afterSource();
      });
      return form;
    },
    /** On a narrow screen the panel covers the canvas: close it so the new template shows. */
    afterSource() {
      if (window.matchMedia('(max-width: 600px)').matches) panels.close('templates');
    },
    mineList() {
      const d = self.data;
      if (!d.signedIn) return null;
      const mine = d.mine || [];
      return crel('section', { class: 'plvtuber-template-mine' },
        crel('h4', __('Your links') + (mine.length ? ` (${mine.length})` : '')),
        mine.length
          ? crel('div', { class: 'plvtuber-template-list' }, mine.map(self.card))
          : crel('p', { class: 'text-muted' }, __('Links to files from your computer appear here, so you can copy them again, move or delete them.')));
    },
    render() {
      const body = self.elements.body;
      if (!body) return;
      const content = [self.currentBox()];
      if (self.data) content.push(self.mineList());
      else if (self.failed) content.push(crel('p', { class: 'text-muted' }, __('Could not load your links.')));
      body.textContent = '';
      crel(body, crel('div', { class: 'plvtuber-templates' }, content));
    }
  };

  return {
    init: self.init,
    refresh: () => self.fetch()
  };
})();
