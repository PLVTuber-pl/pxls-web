const { settings } = require('./settings');
let board;
let query;
let uiHelper;
let modal;

// here all the template stuff happens
module.exports.template = (function() {
  const STYLES_Y = 16;
  const STYLES_X = 16;
  const self = {
    elements: {
      visibles: null, // set to a collection of template and sourceImage in init
      template: $('<canvas>'),
      sourceImage: $('<img>').attr({ crossOrigin: '' }),
      styleImage: $('<img>').attr({ crossOrigin: '' }),
      useCheckbox: $('#template-use'),
      titleInput: $('#template-title'),
      urlInput: $('#template-url'),
      imageErrorWarning: $('#template-image-error-warning'),
      coordsXInput: $('#template-coords-x'),
      coordsYInput: $('#template-coords-y'),
      widthInput: $('#template-width'),
      widthResetBtn: $('#template-width-reset'),
      styleSelect: $('#template-style-mode'),
      styleOptionCustom: $('#template-style-mode-custom'),
      conversionModeSelect: $('#template-conversion-mode-select'),
      opacityPercentage: $('#template-opacity-percentage')
    },
    gl: {
      context: null,
      textures: {
        source: null,
        // this is used as the color attachment of the intermediate framebuffer
        downscaled: null,
        style: null
      },
      framebuffers: {
        // this null is final - it's how the default framebuffer is specified in WebGL
        main: null,
        // this is the buffer into which a 1-to-1 template image is drawn.
        intermediate: null
      },
      buffers: {
        vertex: null
      },
      programs: {
        downscaling: {
          unconverted: null,
          nearestCustom: null
        },
        stylize: null
      }
    },
    corsProxy: {
      base: undefined,
      param: null,
      // a list of sites that will already serve cors-enabled content
      safeHosts: [
        'imgur.com',
        'media.discordapp.net',
        'pxlsfiddle.com',
        'zaix.ru',
        window.location.host
      ]
    },
    queueTimer: 0,
    loading: false,
    _queuedUpdates: {},
    _defaults: {
      url: '',
      x: 0,
      y: 0,
      width: -1,
      title: '',
      convertMode: 'unconverted',
      style: undefined
    },
    options: {},
    // PLVTuber: the shared template on the canvas ({ id, x, y, width, title }), null for any other
    published: null,
    initCORS: function(base, param) {
      self.corsProxy.base = base;
      self.corsProxy.param = param;

      self.loadImage();
    },
    cors: async function(location) {
      var url;
      try {
        url = new URL(location);
      } catch (e) {
        // PLVTuber: not an address at all (e.g. pasted pixel info). Fetching it as-is made the
        // browser request it as a path on this site and fail with HTTP 414; loadImage explains instead.
        return null;
      }
      if (!['http:', 'https:', 'data:'].includes(url.protocol)) {
        return null;
      }

      // PLVTuber: this site's own images (shared templates) never go through the proxy; the
      // host check alone missed them when the site runs on a port (location.host has it).
      if (url.protocol === 'data:' || url.origin === window.location.origin || self.corsProxy.safeHosts.some(h => url.hostname.endsWith(h))) {
        // this url definitely doesn't need proxying
        return url.href;
      } else {
        // this url might need proxying, let's check if it does
        try {
          const response = await fetch(url.href, {
            method: 'HEAD'
          });

          if (response.ok) {
            // we can access the template, return without CORS proxy
            return url.href;
          }
        } catch (error) {}

        // if we're here (response.ok was false or we caught an error)
        // we can't access the template from the browser -- so let's proxy it!

        // as far as i can tell, we don't have a way to tell if it's *specifically* a cors error
        // (at first i thought there was a way, but it turns out it didn't work like i thought it did;
        //   see this thread https://discord.com/channels/298948748317294592/1162469729924034660)

        // this might mean some false positives get through to the proxy (i.e. a webserver that doesn't support HEAD requests)
        // but that's okay! it's still better than the old behavior of proxying *everything* that isn't on the safe hosts list
        if (self.corsProxy.param) {
          return `${self.corsProxy.base}?${self.corsProxy.param}=${encodeURIComponent(url.href)}`;
        } else {
          return `${self.corsProxy.base}/${url.href}`;
        }
      }
    },
    loadImage: async function() {
      if (self.corsProxy.base !== undefined) {
        self.loading = true;

        self.elements.imageErrorWarning.empty();
        self.elements.imageErrorWarning.hide();

        if (self.options.url === undefined) return;

        const source = await self.cors(self.options.url);
        if (source === null) {
          self.elements.imageErrorWarning.text(__('This is not a link to an image. Paste an image address (starting with https://) or choose a file from your computer.'));
          self.elements.imageErrorWarning.show();
          self.loading = false;
          return;
        }

        fetch(source, {
          method: 'GET',
          // PLVTuber: cookies only go to this site (a link staff took down still opens for its
          // author and staff); other hosts still get none.
          credentials: 'same-origin'
        }).then(response => {
          if (response.ok) {
            return response.blob();
          }
          // PLVTuber: our template proxy explains the problem in plain text (Polish)
          const isText = (response.headers.get('content-type') || '').startsWith('text/plain');
          return (isText ? response.text() : Promise.resolve('')).catch(() => '').then(text => {
            throw new Error(text.trim() ? text.trim().slice(0, 200) : `HTTP ${response.status} ${response.statusText}`.trim());
          });
        }).then(blob => {
          const reader = new FileReader();
          reader.onload = () => {
            self.elements.sourceImage.attr('src', reader.result);
          };
          reader.readAsDataURL(blob);
        }).catch(error => {
          self.elements.imageErrorWarning.text(__('Could not load the template image:') + ' ' + error.message);
          self.elements.imageErrorWarning.show();
        }).finally(() => {
          self.loading = false;
        });
      }
    },
    updateSettings: function() {
      self.elements.useCheckbox.prop('checked', self.options.use);
      self.elements.urlInput.val(self.options.url ? self.options.url : '');

      self.elements.titleInput
        .prop('disabled', !self.options.use)
        .val(self.options.title ? self.options.title : '');

      if (self.options.use) {
        settings.board.template.opacity.controls.enable();
      } else {
        settings.board.template.opacity.controls.disable();
      }

      self.elements.coordsXInput
        .prop('disabled', !self.options.use)
        .val(self.options.x);
      self.elements.coordsYInput
        .prop('disabled', !self.options.use)
        .val(self.options.y);

      self.elements.widthInput.prop('disabled', !self.options.use);
      if (self.options.width >= 0) {
        self.elements.widthInput.val(self.options.width);
      } else if (self.elements.template) {
        self.elements.widthInput.val(self.getSourceWidth());
      } else {
        self.elements.widthInput.val(null);
      }

      self.elements.conversionModeSelect.val(self.options.convertMode);
    },
    normalizeTemplateObj(objectToNormalize, direction) {
      // direction: true = url_to_template_obj, else = template_obj_to_url
      // normalize the given update object with settings that may be present from someone guessing options based on the URL

      const iterOver = [['tw', 'width'], ['ox', 'x'], ['oy', 'y'], ['template', 'url'], ['title', 'title'], ['convert', 'convertMode']];
      if (direction !== true) {
        for (let i = 0; i < iterOver.length; i++) { iterOver[i].reverse(); }
      }

      for (let i = 0; i < iterOver.length; i++) {
        const x = iterOver[i];
        if ((x[0] in objectToNormalize) && objectToNormalize[x[1]] == null) { // if "tw" is set on `objectToNormalize` and `objectToNormalize.width` is not set
          objectToNormalize[x[1]] = objectToNormalize[x[0]]; // set `objectToNormalize["width"]` to `objectToNormalize["tw"]`
          delete objectToNormalize[x[0]]; // and delete `objectToNormalize["tw"]`
        }
      }

      return objectToNormalize;
    },
    /**
     * PLVTuber: shows a new template image centred on what the player is looking at, instead of
     * the top-left corner of the canvas (0,0), where a small image was easy to miss.
     * The image is clamped inside the canvas. Pixel art saved enlarged (every art pixel a k×k
     * block) is placed at its real size, so each art pixel covers exactly one canvas pixel; any
     * other image larger than the canvas is shrunk to fit.
     * @param {string} url The template image address or data: URL.
     * @param {object} [extra] More template options (e.g. convertMode).
     */
    placeInView: function(url, extra = {}) {
      if (!url) {
        self._update(Object.assign({ use: true, url: '' }, extra));
        return;
      }
      const apply = (w, h, scale = 1) => {
        const boardW = board.getWidth();
        const boardH = board.getHeight();
        let width = -1;
        if (scale > 1) {
          // enlarged pixel art: back to one canvas pixel per art pixel
          width = w / scale;
          w = width;
          h = h / scale;
        }
        // An image larger than the canvas (e.g. a photo) would cover all of it: shrink it to
        // fit, keeping its proportions. Width box / Reset in settings still give any size.
        if (w > boardW || h > boardH) {
          const ratio = Math.min(boardW / w, boardH / h);
          width = Math.max(1, Math.floor(w * ratio));
          h = Math.max(1, Math.floor(h * ratio));
          w = width;
        }
        const centre = board.fromScreen(window.innerWidth / 2, window.innerHeight / 2, false);
        const fit = (c, size, max) => Math.max(0, Math.min(Math.round(c - size / 2), Math.max(0, max - size)));
        self._update(Object.assign({
          use: true,
          url,
          width,
          x: fit(centre.x, w, boardW),
          y: fit(centre.y, h, boardH)
        }, extra));
      };
      // Read through the same address loadImage uses (proxied when the host has no CORS), so
      // the pixels can be checked for enlarged pixel art. If that fails, the plain image still
      // gives the size; if that fails too, place it at the centre point and let loadImage
      // show the error.
      const plain = () => {
        const probe = new Image();
        probe.onload = () => apply(probe.naturalWidth, probe.naturalHeight);
        probe.onerror = () => apply(0, 0);
        probe.src = url;
      };
      self.cors(url).then(source => {
        if (!source) return plain();
        const probe = new Image();
        probe.crossOrigin = 'anonymous';
        probe.onload = () => apply(probe.naturalWidth, probe.naturalHeight, self.pixelScale(probe));
        probe.onerror = plain;
        probe.src = source;
      }, plain);
    },
    /**
     * PLVTuber: how many times pixel art was enlarged when saved: the largest k for which the
     * image is made of k×k blocks of one colour, lined up from its top-left corner (a 10× export
     * gives 10). 1 for anything else: photos, smoothed or JPEG-compressed images, images too big
     * to check, or ones the browser will not let us read.
     * @param {HTMLImageElement} img A loaded image.
     * @returns {number}
     */
    pixelScale: function(img) {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w < 2 || h < 2 || w * h > 16e6) return 1;
      let data;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        data = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer);
      } catch (e) {
        return 1;
      }
      // fully transparent pixels count as one colour whatever their RGB
      for (let i = 0; i < data.length; i++) {
        if ((data[i] >>> 24) === 0) data[i] = 0;
      }
      const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
      // every place the colour changes must sit on a block edge, so k divides all of them
      let k = gcd(w, h);
      let edges = false;
      for (let y = 0; y < h && k > 1; y++) {
        const row = y * w;
        for (let x = 1; x < w; x++) {
          if (data[row + x] !== data[row + x - 1]) {
            edges = true;
            k = gcd(k, x);
            if (k === 1) return 1;
          }
        }
        if (y > 0) {
          const above = row - w;
          for (let x = 0; x < w; x++) {
            if (data[row + x] !== data[above + x]) {
              edges = true;
              k = gcd(k, y);
              break;
            }
          }
        }
      }
      // one flat colour says nothing about pixel size
      return edges ? k : 1;
    },
    /**
     * PLVTuber: the template style as a link carries it: the name of a built-in style
     * (data-style-key on its option: source, one, dotted-small, ...) or a custom style's address.
     */
    styleKey: function() {
      const value = settings.board.template.style.source.get() || '';
      if (!value) return 'source';
      const option = Array.from(self.elements.styleSelect[0].options)
        .find(o => o.value === value && o.dataset.styleKey);
      if (option) return option.dataset.styleKey;
      return /^https?:\/\//i.test(value) && value.length <= 500 ? value : 'source';
    },
    /**
     * PLVTuber: switches to the style a link carries (see styleKey). Unknown names are ignored.
     * The style stays the player's setting afterwards, as if they had picked it.
     * @param {string} key A style name or a custom style address.
     */
    applyStyleKey: function(key) {
      if (!key || typeof key !== 'string') return;
      try {
        key = decodeURIComponent(key);
      } catch (e) {}
      const option = Array.from(self.elements.styleSelect[0].options)
        .find(o => o.dataset.styleKey === key);
      if (option) {
        settings.board.template.style.source.set(option.value);
      } else if (/^https?:\/\//i.test(key) && key.length <= 500) {
        settings.board.template.style.customsource.set(key);
        settings.board.template.style.source.set(key);
      }
    },
    /**
     * PLVTuber: the shared template on the canvas stops being one (its link was deleted): the
     * canvas keeps the same image as a file of this browser, in the same place, so the template
     * stays and "Copy link" can share it again.
     * @returns {boolean} whether the canvas changed
     */
    detachPublished: function(code) {
      if (!self.options.use || self.publishedCodeOf(self.options.url) !== code) return false;
      const png = self.sourcePng();
      if (!png) return false;
      self.published = null;
      self._update({ url: png, x: self.options.x, y: self.options.y, width: self.options.width, title: self.options.title, convertMode: self.options.convertMode });
      return true;
    },
    /** PLVTuber: a shared template's link code (random, 10 letters and digits). */
    CODE_RE: /^[A-Za-z0-9]{10}$/,
    /** PLVTuber: the image address of a shared template. */
    publishedImageUrl: function(code) {
      return `${window.location.origin}/templates/${code}/image`;
    },
    /** PLVTuber: the shared template code in an image address of ours, or null. */
    publishedCodeOf: function(url) {
      if (typeof url !== 'string') return null;
      const prefix = `${window.location.origin}/templates/`;
      if (!url.startsWith(prefix)) return null;
      const m = /^([A-Za-z0-9]{10})\/image$/.exec(url.slice(prefix.length));
      return m ? m[1] : null;
    },
    /**
     * PLVTuber: shows a shared template where it was saved. A link may move it (ox, oy, tw).
     * Without coordinates of its own the view jumps to the template, so a shared link always
     * shows what it is about.
     * @param {object} t The template as /templates gives it.
     * @param {object} [overrides] x, y, width from the link.
     * @param {boolean} [jump] Centre the view on the template.
     */
    usePublished: function(t, overrides = {}, jump = true) {
      // A link swaps the address (the old template's params go away), which queues "no template"
      // a moment later; this template replaces all of that.
      if (self.queueTimer) clearTimeout(self.queueTimer);
      self.queueTimer = 0;
      self._queuedUpdates = {};
      self.published = { code: t.code, x: t.x, y: t.y, width: t.width, title: t.title };
      const opts = {
        use: true,
        url: self.publishedImageUrl(t.code),
        x: overrides.x != null && !isNaN(overrides.x) ? overrides.x : t.x,
        y: overrides.y != null && !isNaN(overrides.y) ? overrides.y : t.y,
        width: overrides.width != null && !isNaN(overrides.width) ? overrides.width : t.width,
        title: t.title,
        convertMode: t.convertMode
      };
      self._update(opts);
      // the sharer's style: from the link if it has one, else the one saved with the template
      const style = overrides.style || t.style;
      if (style) self.applyStyleKey(style);
      if (jump) {
        const w = opts.width > 0 ? opts.width : t.imageWidth;
        const h = Math.round(w * (t.imageHeight / Math.max(1, t.imageWidth)));
        board.centerOn(opts.x + w / 2, opts.y + h / 2);
      }
    },
    /**
     * PLVTuber: loads the shared template with this code (from a #tpl= link).
     * @returns {Promise<boolean>} whether it loaded
     */
    loadPublished: function(code, overrides = {}, jump = true) {
      if (!self.CODE_RE.test(code || '')) {
        query.remove('tpl', true);
        modal.showText(__('This template link is not complete. Ask for the link again.'));
        return Promise.resolve(false);
      }
      return fetch(`/templates/${code}`, { credentials: 'same-origin' }).then(response => {
        if (!response.ok) {
          return response.text().then(text => { throw new Error(text || `HTTP ${response.status}`); });
        }
        return response.json();
      }).then(t => {
        self.usePublished(t, overrides, jump);
        return true;
      }).catch(error => {
        modal.showText(__('Could not open the template:') + ' ' + error.message);
        return false;
      }).finally(() => {
        // the link has done its job; the address now holds the template itself, as for any other
        query.remove('tpl', true);
      });
    },
    /**
     * PLVTuber: a link that opens the template on the canvas now, at its current position, or
     * null when there is none, or it is a file from this computer (that gets a link by being
     * uploaded, see templateShare.js).
     */
    shareLink: function() {
      if (!self.options.use || !self.options.url) return null;
      const w = self.getDisplayWidth() || 1;
      const h = self.getDisplayHeight() || 1;
      const params = new URLSearchParams();
      params.set('x', String(Math.round(self.options.x + w / 2)));
      params.set('y', String(Math.round(self.options.y + h / 2)));
      params.set('scale', String(Math.max(1, Math.min(20, Math.round(400 / Math.max(w, h))))));
      const code = self.publishedCodeOf(self.options.url);
      if (code) {
        // short link: the server keeps the image, position and conversion
        params.set('tpl', code);
        const p = self.published && self.published.code === code ? self.published : null;
        if (!p || p.x !== self.options.x) params.set('ox', String(self.options.x));
        if (!p || p.y !== self.options.y) params.set('oy', String(self.options.y));
        if (!p || p.width !== self.options.width) params.set('tw', String(self.options.width));
      } else {
        if (self.options.url.startsWith('data:')) return null;
        params.set('template', self.options.url);
        params.set('ox', String(self.options.x));
        params.set('oy', String(self.options.y));
        params.set('tw', String(self.options.width));
        params.set('convert', self.options.convertMode);
      }
      if (self.options.title) params.set('title', self.options.title);
      // how the template looks (dotted, numbers, ...): others see it the same way
      const style = self.styleKey();
      if (style !== 'source') params.set('style', style);
      return `${window.location.origin}/#${params.toString()}`;
    },
    /**
     * PLVTuber: the template image as a PNG data URL (for publishing), or null while none is
     * loaded. Always the original image, whatever the style or width.
     */
    sourcePng: function() {
      const img = self.elements.sourceImage[0];
      if (!self.options.use || !img || !img.naturalWidth) return null;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      try {
        return canvas.toDataURL('image/png');
      } catch (e) {
        return null;
      }
    },
    queueUpdate: function(obj) {
      obj = self.normalizeTemplateObj(obj, true);
      self._queuedUpdates = Object.assign(self._queuedUpdates, obj);
      if (self.queueTimer) {
        clearTimeout(self.queueTimer);
      }
      self.queueTimer = setTimeout(function() {
        self._update(self._queuedUpdates);
        self._queuedUpdates = {};
        self.queueTimer = 0;
      }, 200);
    },
    _update: function(options, updateSettings = true) {
      if (!Object.keys(options).length) {
        return;
      }

      const urlUpdated = (options.url !== self.options.url && decodeURIComponent(options.url) !== self.options.url && options.url != null);
      if (options.url != null && options.url.length > 0) {
        options.url = decodeURIComponent(options.url);
      }
      if (options.title != null && options.title.length > 0) {
        options.title = decodeURIComponent(options.title);
      }

      // fix for `width` and other props being set after disabling template with the 'v' key then enabling a template without said prop set in the URL.
      if (urlUpdated && !self.options.use) {
        ['width', 'x', 'y', 'convertMode'].forEach(x => {
          if (!Object.prototype.hasOwnProperty.call(options, x)) {
            options[x] = self._defaults[x];
          }
        });
      }

      options = Object.assign({}, self._defaults, self.options, self.normalizeTemplateObj(options, true)); // ensure every option needed to move forward is present
      Object.keys(self._defaults).forEach(x => { // and make sure they're all usable "out of the box"
        if (options[x] == null || (typeof options[x] === 'number' && isNaN(options[x]))) {
          options[x] = self._defaults[x];
        }
      });

      if (!(options.convertMode in self.gl.programs.downscaling)) {
        options.convertMode = self._defaults.convertMode;
      }

      const newConvertMode = options.convertMode !== self.options.convertMode;
      if (self.published && self.publishedCodeOf(options.url) !== self.published.code) self.published = null;
      const wasUsed = self.options.use === true;

      self.options = options;

      if (options.url.length === 0 || options.use === false) {
        // Forget the saved template only when the player clears its link. Hiding it (V key,
        // checkbox) or a failed image load keeps it for the next visit.
        if (wasUsed && options.url.length === 0) self.forgetSaved();
        self.options.use = false;
        board.update(true);
        ['template', 'ox', 'oy', 'tw', 'title', 'convert'].forEach(x => query.remove(x, true));
      } else {
        self.options.use = true;
        if (urlUpdated === true) {
          self.loadImage();
        }

        if (!self.loading && (self.isDirty() || newConvertMode)) {
          self.rasterizeTemplate();
        }

        [['url', 'template'], ['x', 'ox'], ['y', 'oy'], ['width', 'tw'], ['title', 'title'], ['convertMode', 'convert']].forEach(x => {
          query.set(x[1], self.options[x[0]], true);
        });
        self.save();
      }

      if (self.elements.styleImage.prop('src') !== self.options.style) {
        self.cors(self.options.style).then(url => {
          // no style ("Use Source Style") or not an address: nothing to load
          if (url === null) return;
          fetch(url, {
            method: 'GET',
            credentials: 'omit'
          }).then(response => {
            if (response.ok) {
              return response.blob();
            } else {
              throw new Error(`HTTP ${response.status} ${response.statusText}`);
            }
          }).then(blob => {
            const reader = new FileReader();
            reader.onload = () => {
              self.elements.styleImage.attr('src', reader.result);
            };
            reader.readAsDataURL(blob);
          });
        });
      }

      self.applyOptions();

      if (updateSettings) {
        self.updateSettings();
      }
      document.title = uiHelper.getTitle();
      // PLVTuber: the Templates panel follows the template on the canvas
      $(window).trigger('pxls:template:updated');

      self.setPixelated(query.get('scale') >= self.getWidthRatio());
    },
    usesStyle() {
      return !!self.options.style;
    },
    applyOptions() {
      if (self.options.use) {
        [['left', 'x'], ['top', 'y']].forEach(x => {
          self.elements.visibles.css(x[0], self.options[x[1]]);
        });
      }

      self.elements.visibles.css('opacity', settings.board.template.opacity.get());

      self.elements.template.toggleClass('hidden', !self.options.use || !self.usesStyle());
      self.elements.sourceImage.toggleClass('hidden', !self.options.use || self.usesStyle());
    },
    updateSize: function() {
      self.elements.visibles.css({
        width: self.getDisplayWidth()
      });
      self.elements.template.attr({
        width: self.getInternalWidth(),
        height: self.getInternalHeight()
      });
    },
    isDirty: function() {
      return parseFloat(self.elements.visibles.css('width')) !== self.getDisplayWidth() ||
        parseFloat(self.elements.visibles.attr('width')) !== self.getInternalWidth() ||
        parseFloat(self.elements.visibles.attr('height')) !== self.getInternalHeight();
    },
    disableTemplate: function() {
      self._update({ url: null });
    },
    draw: function(ctx2, pxlX, pxlY) {
      if (!self.options.use) {
        return;
      }
      let width = self.elements.template[0].width;
      let height = self.elements.template[0].height;
      // PLVTuber: nothing to draw until the image is loaded (drawImage throws on a 0×0 canvas)
      if (!width || !height) return;
      const scale = board.getScale();
      if (self.options.width !== -1) {
        height *= (self.options.width / width);
        width = self.options.width;
      }
      ctx2.globalAlpha = settings.board.template.opacity.get();
      ctx2.drawImage(self.elements.template[0], (self.options.x - pxlX) * scale, (self.options.y - pxlY) * scale, width * scale, height * scale);
    },
    init: function() {
      board = require('./board').board;
      query = require('./query').query;
      uiHelper = require('./uiHelper').uiHelper;
      modal = require('./modal').modal;
      self.elements.visibles = $().add(self.elements.template).add(self.elements.sourceImage).addClass('noselect board-template');

      self.elements.imageErrorWarning.hide();

      self.elements.useCheckbox.change((e) => self._update({ use: e.target.checked }));
      self.elements.titleInput.change((e) => self._update({ title: e.target.value }, false));
      self.elements.urlInput.change((e) => {
        // PLVTuber: a new template (none shown yet) starts in the middle of the view; a changed
        // link for a template already on the canvas keeps its position.
        if (self.options.use) self._update({ use: true, url: e.target.value });
        else self.placeInView(e.target.value);
      });

      self.elements.coordsXInput.on('change input', (e) => self._update({ x: parseInt(e.target.value) }, false));
      self.elements.coordsYInput.on('change input', (e) => self._update({ y: parseInt(e.target.value) }, false));

      self.elements.widthInput.on('change input', (e) => self._update({ width: parseFloat(e.target.value) }, false));
      self.elements.widthResetBtn.on('click', (e) => self._update({ width: -1 }));

      settings.board.template.opacity.listen((value) => {
        self.elements.opacityPercentage.text(`${Math.floor(value * 100)}%`);
        self.applyOptions();
      });

      settings.board.template.style.source.listen((style) => {
        // NOTE ([  ]): this is basically a hack. Order of operations is
        // pretty messed up around here and if options are updated before the
        // url has loaded then pxls will just trash the url template.
        // Also, attempting to load the style before the proxy data exists
        // should never work anyway, so it's a good guard point to wait for.
        if (self.corsProxy.base === undefined) {
          self.options.style = style;
        } else {
          self._update({ style });
        }
      });
      settings.board.template.style.customsource.listen((value) => {
        self.elements.styleOptionCustom.attr({ value });
        // NOTE ([  ]): If this is the first call, the select may not have
        // the correct value selected if it was custom. Since the custom value
        // is now there — as per the above call — refreshing the value prompts
        // the correct selection.
        settings.board.template.style.source.set(settings.board.template.style.source.get());
        // Make sure settings knows that "Custom…" has a new value.
        self.elements.styleSelect.trigger('change');
      });

      self.elements.conversionModeSelect.on('change input', (e) => self._update({ convertMode: e.target.value }));

      self.updateSettings();

      let VKeyPressed = false;
      // `e` is a key event.
      // True if v key is the focus of the event.
      const testForV = (e) => e.key === 'v' || e.key === 'KeyV' || e.key === 'V' || e.which === 86;

      $(window).keydown(function(e) {
        if (['INPUT', 'TEXTAREA'].includes(e.target.nodeName)) {
          // prevent inputs from triggering shortcuts
          return;
        }

        if (testForV(e)) {
          if (VKeyPressed) {
            return;
          }
          VKeyPressed = true;

          self._update({ use: !self.options.use });
        }
      });

      $(window).keyup(function(e) {
        if (testForV(e)) {
          VKeyPressed = false;
        }
      });

      $(window).keydown(function(evt) {
        if (['INPUT', 'TEXTAREA'].includes(evt.target.nodeName)) {
          // prevent inputs from triggering shortcuts
          return;
        }

        if (self.options.use) {
          switch (evt.originalEvent.code || evt.originalEvent.keyCode || evt.originalEvent.which || evt.originalEvent.key) {
            case 'ControlLeft':
            case 'ControlRight':
            case 'Control':
            case 17:
            case 'AltLeft':
            case 'AltRight':
            case 'Alt':
            case 18:
              evt.preventDefault();
              self.elements.visibles.css('pointer-events', 'initial');
              break;
          }
        }
        let newOpacity = 0;
        switch (evt.code || evt.keyCode || evt.which || evt.key) {
          case 'PageUp':
          case 33:
            newOpacity = Math.min(1, self.options.opacity + 0.1);
            settings.board.template.opacity.set(newOpacity);
            break;
          case 'PageDown':
          case 34:
            newOpacity = Math.max(0, self.options.opacity - 0.1);
            settings.board.template.opacity.set(newOpacity);
            break;
        }
      }).on('keyup blur', self.stopDragging);

      const drag = {
        x: 0,
        y: 0
      };

      self.elements.visibles.data(
        'dragging', false
      ).on('mousedown pointerdown', function(evt) {
        if (evt.ctrlKey || evt.altKey) {
          evt.preventDefault();
          $(self.elements.visibles).data('dragging', true);
          drag.x = evt.clientX;
          drag.y = evt.clientY;
          evt.stopPropagation();
        }
      });

      $(document).on('mouseup pointerup', function(evt) {
        if ($(self.elements.visibles).data('dragging')) {
          evt.preventDefault();
          $(self.elements.visibles).data('dragging', false);
          evt.stopPropagation();
        }
      }).on('mousemove pointermove', function(evt) {
        if ($(self.elements.visibles).data('dragging')) {
          evt.preventDefault();
          if (!evt.ctrlKey && !evt.altKey) {
            self.stopDragging();
            return;
          }
          const pxOld = board.fromScreen(drag.x, drag.y);
          const pxNew = board.fromScreen(evt.clientX, evt.clientY);
          const dx = (pxNew.x) - (pxOld.x);
          const dy = (pxNew.y) - (pxOld.y);
          const newX = self.options.x + dx;
          const newY = self.options.y + dy;
          self._update({ x: newX, y: newY });
          query.set({ ox: newX, oy: newY }, true);
          if (dx !== 0) {
            drag.x = evt.clientX;
          }
          if (dy !== 0) {
            drag.y = evt.clientY;
          }
        }
      });

      self.elements.styleImage.on('load', function(e) {
        self.loadStyle(!self.loading);
      });

      self.elements.sourceImage.on('load', (e) => {
        self.loading = false;
        self.rasterizeTemplate();
        if (!(self.options.width >= 0)) {
          self.elements.widthInput.val(self.elements.sourceImage[0].naturalWidth);
        }
        self.elements.visibles.toggleClass('pixelate', query.get('scale') > self.getWidthRatio());
      }).on('error', () => {
        self.loading = false;
        self.elements.imageErrorWarning.show();
        self.elements.imageErrorWarning.text(__('There was an error getting the image'));
        self._update({ use: false });
      });

      if (board.update(true)) {
        return;
      }
      board.getRenderBoard().parent().prepend(self.elements.visibles);
    },
    webinit: function(data) {
      self.initGl(self.elements.template[0].getContext('webgl', {
        premultipliedAlpha: false
      }), data.palette);

      self.initCORS(data.corsBase, data.corsParam);

      // A link with its own template wins; otherwise bring back the last one used in this browser.
      if (!query.get('template') && !query.get('tpl')) {
        const saved = self.loadSaved();
        if (saved) {
          self.queueUpdate({ template: saved.url, ox: saved.x, oy: saved.y, tw: saved.width, title: saved.title || '', convert: saved.convertMode, use: true });
        }
      }

      if (!self.loading) {
        self.rasterizeTemplate();
      }
    },
    // PLVTuber: the template lives in the page address only, so it was lost when the canvas
    // was opened without that link. The last template is kept in this browser instead.
    SAVED_KEY: 'pixelki.template',
    save() {
      try {
        const { url, x, y, width, title, convertMode } = self.options;
        localStorage.setItem(self.SAVED_KEY, JSON.stringify({ url, x, y, width, title, convertMode }));
      } catch (e) {}
    },
    loadSaved() {
      try {
        const saved = JSON.parse(localStorage.getItem(self.SAVED_KEY));
        return saved && typeof saved.url === 'string' && saved.url.length ? saved : null;
      } catch (e) {
        return null;
      }
    },
    forgetSaved() {
      try { localStorage.removeItem(self.SAVED_KEY); } catch (e) {}
    },
    stopDragging: function() {
      if (self.options.use) {
        self.elements.visibles.css('pointer-events', 'none').data('dragging', false);
      }
    },
    isDragging: function() {
      $(self.elements.visibles).data('dragging');
    },
    setPixelated: function(pixelate = true) {
      self.elements.visibles.toggleClass('pixelate', pixelate);
    },
    getWidthRatio: function() {
      if (self.usesStyle()) {
        return self.getInternalWidth() / self.getDisplayWidth();
      } else {
        return self.getSourceWidth() / self.getDisplayWidth();
      }
    },
    getDownscaleWidthRatio: function() {
      return self.getSourceWidth() / self.getDisplayWidth();
    },
    getDownscaleHeightRatio: function() {
      return self.getSourceHeight() / self.getDisplayHeight();
    },
    getDisplayWidth: function() {
      return Math.round(self.options.width >= 0 ? self.options.width : self.getSourceWidth());
    },
    getDisplayHeight: function() {
      return Math.round(self.getDisplayWidth() * self.getAspectRatio());
    },
    getStyleWidth: function() {
      return self.elements.styleImage[0].naturalWidth / STYLES_X;
    },
    getStyleHeight: function() {
      return self.elements.styleImage[0].naturalHeight / STYLES_Y;
    },
    getSourceWidth: function() {
      return self.elements.sourceImage[0].naturalWidth;
    },
    getSourceHeight: function() {
      return self.elements.sourceImage[0].naturalHeight;
    },
    getAspectRatio: function() {
      return self.getSourceWidth() === 0 ? 1 : self.getSourceHeight() / self.getSourceWidth();
    },
    getInternalWidth: function() {
      return self.getDisplayWidth() * self.getStyleWidth();
    },
    getInternalHeight: function() {
      return self.getDisplayHeight() * self.getStyleHeight();
    },
    loadStyle: function(redraw = true) {
      const style = self.elements.styleImage[0];
      if (self.gl.context !== null && style.naturalWidth !== 0 && style.naturalHeight !== 0) {
        self.gl.context.activeTexture(self.gl.context.TEXTURE1);
        self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, self.gl.textures.style);
        self.gl.context.texImage2D(
          self.gl.context.TEXTURE_2D,
          0,
          self.gl.context.ALPHA,
          self.gl.context.ALPHA,
          self.gl.context.UNSIGNED_BYTE,
          style
        );
        if (redraw) {
          self.stylizeTemplate();
        }
      }
    },
    initGl: function(context, palette) {
      self.gl.context = context;
      if (self.gl.context === null) {
        console.info('WebGL is unsupported on this system');
        return;
      }
      self.gl.context.clearColor(0, 0, 0, 0);
      // self.gl.context.pixelStorei(self.gl.context.UNPACK_COLORSPACE_CONVERSION_WEBGL, self.gl.context.NONE);
      self.gl.context.pixelStorei(self.gl.context.UNPACK_FLIP_Y_WEBGL, true);
      self.gl.textures.source = self.createGlTexture();
      self.gl.textures.downscaled = self.createGlTexture();
      self.gl.framebuffers.intermediate = self.gl.context.createFramebuffer();
      self.gl.context.bindFramebuffer(self.gl.context.FRAMEBUFFER, self.gl.framebuffers.intermediate);
      self.gl.context.framebufferTexture2D(
        self.gl.context.FRAMEBUFFER,
        self.gl.context.COLOR_ATTACHMENT0,
        self.gl.context.TEXTURE_2D,
        self.gl.textures.downscaled,
        0
      );
      self.gl.textures.style = self.createGlTexture();
      self.loadStyle(false);
      self.gl.buffers.vertex = self.gl.context.createBuffer();
      self.gl.context.bindBuffer(self.gl.context.ARRAY_BUFFER, self.gl.buffers.vertex);
      self.gl.context.bufferData(
        self.gl.context.ARRAY_BUFFER,
        new Float32Array([
          -1, -1,
          -1, 1,
          1, -1,
          1, 1
        ]),
        self.gl.context.STATIC_DRAW
      );
      const identityVertexShader = `
        attribute vec2 a_Pos;
        varying vec2 v_TexCoord;
        void main() {
          v_TexCoord = a_Pos * vec2(0.5, 0.5) + vec2(0.5, 0.5);
          gl_Position = vec4(a_Pos, 0.0, 1.0);
        }
      `;
      const paletteDefs = `
        #define PALETTE_LENGTH ${palette.length}
        #define PALETTE_MAXSIZE 255.0
        #define PALETTE_TRANSPARENT (PALETTE_MAXSIZE - 1.0) / PALETTE_MAXSIZE
        #define PALETTE_UNKNOWN 1.0
      `;
      const diffCustom = `
        #define LUMA_WEIGHTS vec3(0.299, 0.587, 0.114)
        // a simple custom colorspace that stores:
        // - brightness
        // - red/green-ness
        // - blue/yellow-ness
        // this storing of contrasts is similar to how humans
        // see color difference and provides a simple difference function
        // with decent results.
        vec3 rgb2Custom(vec3 rgb) {
          return vec3(
            length(rgb * LUMA_WEIGHTS),
            rgb.r - rgb.g,
            rgb.b - (rgb.r + rgb.g) / 2.0
          );
        }
        float diffCustom(vec3 col1, vec3 col2) {
          return length(rgb2Custom(col1) - rgb2Custom(col2));
        }
      `;
      const downscalingFragmentShader = (comparisonFunctionName = null) => `
        // PLVTuber: high precision where the GPU has it. GPUs that run mediump as real 16-bit
        // floats (e.g. AMD with Mesa) matched every colour to palette entry 0 (white), so
        // styled templates came out blank.
        #ifdef GL_FRAGMENT_PRECISION_HIGH
          precision highp float;
        #else
          precision mediump float;
        #endif
        // GLES (and thus WebGL) does not support dynamic for loops
        // the workaround is to specify the condition as an upper bound
        // then break the loop early if we reach our dynamic limit 
        #define MAX_SAMPLE_SIZE 16.0
        
        ${paletteDefs}
        ${comparisonFunctionName !== null ? '#define CONVERT_COLORS' : ''}
        #define HIGHEST_DIFF 999999.9
        uniform sampler2D u_Template;
        uniform vec2 u_TexelSize;
        uniform vec2 u_SampleSize;
        uniform vec3 u_Palette[PALETTE_LENGTH];
        varying vec2 v_TexCoord;
        const float epsilon = 1.0 / 128.0;
        // The alpha channel is used to index the palette: 
        const vec4 transparentColor = vec4(0.0, 0.0, 0.0, PALETTE_TRANSPARENT);
        ${diffCustom}
        void main () {
          vec4 color = vec4(0.0);
          vec2 actualSampleSize = min(u_SampleSize, vec2(MAX_SAMPLE_SIZE));
          vec2 sampleTexSize = u_TexelSize / actualSampleSize;
          // sample is taken from center of fragment
          // this moves the coordinates to the starting corner and to the center of the sample texel
          vec2 sampleOrigin = v_TexCoord - sampleTexSize * (actualSampleSize / 2.0 - 0.5);
          float sampleCount = 0.0;
          for(float x = 0.0; x < MAX_SAMPLE_SIZE; x++) {
            if(x >= u_SampleSize.x) {
              break;
            }
            for(float y = 0.0; y < MAX_SAMPLE_SIZE; y++) {
              if(y >= u_SampleSize.y) {
                break;
              }
              vec2 pos = sampleOrigin + sampleTexSize * vec2(x, y);
              vec4 sample = texture2D(u_Template, pos);
              // pxlsfiddle uses the alpha channel of the first pixel to store
              // scale information. This can affect color sampling, so drop the
              // top-left-most subtexel unless its alpha is typical (1 or 0 exactly).
              if(x == 0.0 && y == 0.0
                && pos.x < u_TexelSize.x && (1.0 - pos.y) < u_TexelSize.y
                && sample.a != 1.0) {
                continue;
              }
              if(sample.a == 0.0) {
                continue;
              }
              color += sample;
              sampleCount++;
            }
          }
          if(sampleCount == 0.0) {
            gl_FragColor = transparentColor;
            return;
          }
          color /= sampleCount;
          #ifdef CONVERT_COLORS
            float bestDiff = HIGHEST_DIFF;
            int bestIndex = int(PALETTE_MAXSIZE);
            vec3 bestColor = vec3(0.0);
            for(int i = 0; i < PALETTE_LENGTH; i++) {
              float diff = ${comparisonFunctionName}(color.rgb, u_Palette[i]);
              if(diff < bestDiff) {
                bestDiff = diff;
                bestIndex = i;
                bestColor = u_Palette[i];
              }
            }
            gl_FragColor = vec4(bestColor, float(bestIndex) / PALETTE_MAXSIZE);
          #else
            for(int i = 0; i < PALETTE_LENGTH; i++) {
              if(all(lessThan(abs(u_Palette[i] - color.rgb), vec3(epsilon)))) {
                gl_FragColor = vec4(u_Palette[i], float(i) / PALETTE_MAXSIZE);
                return;
              }
            }
            gl_FragColor = vec4(color.rgb, PALETTE_UNKNOWN);
          #endif
        }
      `;
      self.gl.programs.downscaling.unconverted = self.createGlProgram(identityVertexShader, downscalingFragmentShader(null));
      self.gl.programs.downscaling.nearestCustom = self.createGlProgram(identityVertexShader, downscalingFragmentShader('diffCustom'));
      const int2rgb = i => [(i >> 16) & 0xFF, (i >> 8) & 0xFF, i & 0xFF];
      const paletteBuffer = new Float32Array(palette.flatMap(c => int2rgb(parseInt(c.value, 16)).map(c => c / 255)));
      for (const program of Object.values(self.gl.programs.downscaling)) {
        self.gl.context.useProgram(program);
        const posLocation = self.gl.context.getAttribLocation(program, 'a_Pos');
        self.gl.context.vertexAttribPointer(posLocation, 2, self.gl.context.FLOAT, false, 0, 0);
        self.gl.context.enableVertexAttribArray(posLocation);
        self.gl.context.uniform1i(self.gl.context.getUniformLocation(program, 'u_Template'), 0);
        self.gl.context.uniform3fv(self.gl.context.getUniformLocation(program, 'u_Palette'), paletteBuffer);
      }
      self.gl.programs.stylize = self.createGlProgram(identityVertexShader, `
        // PLVTuber: high precision where the GPU has it. GPUs that run mediump as real 16-bit
        // floats (e.g. AMD with Mesa) matched every colour to palette entry 0 (white), so
        // styled templates came out blank.
        #ifdef GL_FRAGMENT_PRECISION_HIGH
          precision highp float;
        #else
          precision mediump float;
        #endif
        #define STYLES_X float(${STYLES_X})
        #define STYLES_Y float(${STYLES_Y})
        ${paletteDefs}
        uniform sampler2D u_Template;
        uniform sampler2D u_Style;
        uniform vec2 u_TexelSize;
        varying vec2 v_TexCoord;
        const vec2 styleSize = vec2(1.0 / STYLES_X, 1.0 / STYLES_Y);
        void main () {
          vec4 templateSample = texture2D(u_Template, v_TexCoord);
          float index = floor(templateSample.a * PALETTE_MAXSIZE + 0.5);
          vec2 indexCoord = vec2(mod(index, STYLES_X), STYLES_Y - floor(index / STYLES_Y) - 1.0);
          vec2 subTexCoord = mod(v_TexCoord, u_TexelSize) / u_TexelSize;
          vec2 styleCoord = (indexCoord + subTexCoord) * styleSize;
          
          vec4 styleMask = vec4(1.0, 1.0, 1.0, texture2D(u_Style, styleCoord).a);
          gl_FragColor = vec4(templateSample.rgb, templateSample.a == PALETTE_TRANSPARENT ? 0.0 : 1.0) * styleMask;
        }
      `);
      self.gl.context.useProgram(self.gl.programs.stylize);
      const stylePosLocation = self.gl.context.getAttribLocation(self.gl.programs.stylize, 'a_Pos');
      self.gl.context.vertexAttribPointer(stylePosLocation, 2, self.gl.context.FLOAT, false, 0, 0);
      self.gl.context.enableVertexAttribArray(stylePosLocation);
      self.gl.context.uniform1i(self.gl.context.getUniformLocation(self.gl.programs.stylize, 'u_Template'), 0);
      self.gl.context.uniform1i(self.gl.context.getUniformLocation(self.gl.programs.stylize, 'u_Style'), 1);
    },
    createGlProgram: function(vertexSource, fragmentSource) {
      const program = self.gl.context.createProgram();
      self.gl.context.attachShader(program, self.createGlShader(self.gl.context.VERTEX_SHADER, vertexSource));
      self.gl.context.attachShader(program, self.createGlShader(self.gl.context.FRAGMENT_SHADER, fragmentSource));
      self.gl.context.linkProgram(program);
      if (!self.gl.context.getProgramParameter(program, self.gl.context.LINK_STATUS)) {
        throw new Error('Failed to link WebGL template program:\n\n' + self.gl.context.getProgramInfoLog(program));
      }
      return program;
    },
    createGlShader: function(type, source) {
      const shader = self.gl.context.createShader(type);
      self.gl.context.shaderSource(shader, source);
      self.gl.context.compileShader(shader);
      if (!self.gl.context.getShaderParameter(shader, self.gl.context.COMPILE_STATUS)) {
        throw new Error('Failed to compile WebGL template shader:\n\n' + self.gl.context.getShaderInfoLog(shader));
      }
      return shader;
    },
    createGlTexture: function() {
      const texture = self.gl.context.createTexture();
      self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, texture);
      self.gl.context.texParameteri(self.gl.context.TEXTURE_2D, self.gl.context.TEXTURE_WRAP_S, self.gl.context.CLAMP_TO_EDGE);
      self.gl.context.texParameteri(self.gl.context.TEXTURE_2D, self.gl.context.TEXTURE_WRAP_T, self.gl.context.CLAMP_TO_EDGE);
      self.gl.context.texParameteri(self.gl.context.TEXTURE_2D, self.gl.context.TEXTURE_MIN_FILTER, self.gl.context.NEAREST);
      self.gl.context.texParameteri(self.gl.context.TEXTURE_2D, self.gl.context.TEXTURE_MAG_FILTER, self.gl.context.NEAREST);
      return texture;
    },
    rasterizeTemplate: function() {
      self.downscaleTemplate();
      self.stylizeTemplate();
    },
    downscaleTemplate: function() {
      const width = self.getDisplayWidth();
      const height = self.getDisplayHeight();
      if (self.gl.context == null || width === 0 || height === 0) {
        return;
      }
      // set the framebuffer size before rendering to it
      self.gl.context.activeTexture(self.gl.context.TEXTURE0);
      self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, self.gl.textures.downscaled);
      self.gl.context.texImage2D(
        self.gl.context.TEXTURE_2D,
        0,
        self.gl.context.RGBA,
        width,
        height,
        0,
        self.gl.context.RGBA,
        self.gl.context.UNSIGNED_BYTE,
        null
      );

      self.gl.context.bindFramebuffer(self.gl.context.FRAMEBUFFER, self.gl.framebuffers.intermediate);
      self.gl.context.clear(self.gl.context.COLOR_BUFFER_BIT);
      self.gl.context.viewport(0, 0, width, height);

      const program = self.gl.programs.downscaling[self.options.convertMode];

      self.gl.context.useProgram(program);

      self.gl.context.uniform2f(
        self.gl.context.getUniformLocation(program, 'u_SampleSize'),
        Math.max(1, self.getDownscaleWidthRatio()),
        Math.max(1, self.getDownscaleHeightRatio())
      );
      self.gl.context.uniform2f(
        self.gl.context.getUniformLocation(program, 'u_TexelSize'),
        1 / self.getDisplayWidth(),
        1 / self.getDisplayHeight()
      );

      self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, self.gl.textures.source);

      const texture = self.elements.sourceImage[0];

      self.gl.context.texImage2D(
        self.gl.context.TEXTURE_2D,
        0,
        self.gl.context.RGBA,
        self.gl.context.RGBA,
        self.gl.context.UNSIGNED_BYTE,
        texture
      );

      self.gl.context.drawArrays(self.gl.context.TRIANGLE_STRIP, 0, 4);
    },
    stylizeTemplate: function() {
      self.updateSize();

      const width = self.getInternalWidth();
      const height = self.getInternalHeight();

      if (self.gl.context == null || width === 0 || height === 0) {
        return;
      }

      self.gl.context.bindFramebuffer(self.gl.context.FRAMEBUFFER, self.gl.framebuffers.main);
      self.gl.context.clear(self.gl.context.COLOR_BUFFER_BIT);
      self.gl.context.viewport(0, 0, width, height);

      self.gl.context.useProgram(self.gl.programs.stylize);

      self.gl.context.uniform2f(
        self.gl.context.getUniformLocation(self.gl.programs.stylize, 'u_TexelSize'),
        1 / self.getDisplayWidth(),
        1 / self.getDisplayHeight()
      );

      self.gl.context.activeTexture(self.gl.context.TEXTURE0);
      self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, self.gl.textures.downscaled);

      self.gl.context.activeTexture(self.gl.context.TEXTURE1);
      self.gl.context.bindTexture(self.gl.context.TEXTURE_2D, self.gl.textures.style);

      self.gl.context.drawArrays(self.gl.context.TRIANGLE_STRIP, 0, 4);
    }
  };
  return {
    normalizeTemplateObj: self.normalizeTemplateObj,
    update: self._update,
    placeInView: self.placeInView,
    pixelScale: self.pixelScale,
    draw: self.draw,
    init: self.init,
    webinit: self.webinit,
    queueUpdate: self.queueUpdate,
    getOptions: () => self.options,
    setPixelated: self.setPixelated,
    getDisplayWidth: self.getDisplayWidth,
    getDisplayHeight: self.getDisplayHeight,
    getWidthRatio: self.getWidthRatio,
    usePublished: self.usePublished,
    loadPublished: self.loadPublished,
    publishedCodeOf: self.publishedCodeOf,
    detachPublished: self.detachPublished,
    styleKey: self.styleKey,
    applyStyleKey: self.applyStyleKey,
    shareLink: self.shareLink,
    sourcePng: self.sourcePng
  };
})();
