// PLVTuber Pixelki: live cursors of other players.
//
// Signed-in players share where they point on the board (setting board.cursors.share);
// the server batches positions four times a second and sends `cursors` packets with the
// changed ones and the ids that went away. Markers glide to new positions so 4 updates a
// second still look smooth, and follow the board while it is panned or zoomed.
const { socket } = require('./socket');
const { settings } = require('./settings');

let board;
let user;

module.exports.cursors = (function() {
  const SEND_MS = 200; // the server batches at 250 ms; sending faster only costs bandwidth
  const KEEPALIVE_MS = 10 * 1000; // the server forgets a cursor after 15 s of silence
  const COLORS = ['#535bf2', '#e5484d', '#12a594', '#f76b15', '#8e4ec6', '#0090ff', '#d6409f', '#46a758', '#ab6400', '#3e63dd'];

  const self = {
    layer: null,
    others: new Map(), // id -> { name, x, y, sx, sy, el }
    animating: false,
    lastSent: null,
    pending: null,
    lastSentAt: 0,

    webinit: function() {
      board = require('./board').board;
      user = require('./user').user;

      self.layer = crel('div', { id: 'cursor-layer', 'aria-hidden': 'true' });
      document.getElementById('board-container').appendChild(self.layer);

      socket.on('cursors', self.receive);

      settings.board.cursors.show.listen(function(value) {
        self.layer.classList.toggle('hidden', !value);
        if (value) self.animate();
      });
      settings.board.cursors.share.listen(function(value) {
        if (!value) self.hide();
      });

      // Board rendering differs by browser (canvas or a zoomed image), so listen on the
      // window and keep only pointers that are over the board area, not over the UI.
      const container = document.getElementById('board-container');
      window.addEventListener('pointermove', function(evt) {
        if (container.contains(evt.target)) self.track(evt.clientX, evt.clientY);
        else self.hide();
      }, { passive: true });
      document.documentElement.addEventListener('pointerleave', self.hide);
      $(window).on('blur', self.hide);
      document.addEventListener('visibilitychange', function() {
        if (document.hidden) self.hide();
      });

      setInterval(self.flush, SEND_MS);
    },

    // --- sending -------------------------------------------------------------
    canShare: function() {
      return user && user.isLoggedIn() && settings.board.cursors.share.get() && !document.hidden;
    },

    track: function(clientX, clientY) {
      const width = board.getWidth();
      const height = board.getHeight();
      if (!self.canShare() || !width) return;
      const pos = board.fromScreen(clientX, clientY, true);
      if (pos.x < 0 || pos.y < 0 || pos.x >= width || pos.y >= height) {
        self.hide();
        return;
      }
      self.pending = { x: pos.x, y: pos.y };
    },

    hide: function() {
      self.pending = null;
      if (self.lastSent && self.lastSent.x >= 0) {
        self.send({ x: -1, y: -1 });
      }
    },

    flush: function() {
      const now = Date.now();
      if (self.pending) {
        const p = self.pending;
        const changed = !self.lastSent || self.lastSent.x !== p.x || self.lastSent.y !== p.y;
        if (changed || now - self.lastSentAt > KEEPALIVE_MS) self.send(p);
      }
    },

    send: function(pos) {
      self.lastSent = pos;
      self.lastSentAt = Date.now();
      socket.send({ type: 'cursor', x: pos.x, y: pos.y });
    },

    // --- showing others ------------------------------------------------------
    receive: function(data) {
      const myName = user && user.getUsername();
      (data.gone || []).forEach(function(id) {
        const c = self.others.get(id);
        if (c) {
          c.el.remove();
          self.others.delete(id);
        }
      });
      (data.cursors || []).forEach(function(cur) {
        if (myName && cur.name === myName) return;
        let c = self.others.get(cur.id);
        if (!c) {
          const color = COLORS[Math.abs(cur.id) % COLORS.length];
          const el = crel('div', { class: 'remote-cursor', style: '--cursor-color: ' + color },
            crel('span', { class: 'remote-cursor-dot' }),
            crel('span', { class: 'remote-cursor-name' }, cur.name)
          );
          self.layer.appendChild(el);
          c = { name: cur.name, x: cur.x, y: cur.y, sx: cur.x, sy: cur.y, el: el };
          self.others.set(cur.id, c);
        }
        c.x = cur.x;
        c.y = cur.y;
      });
      self.animate();
    },

    animate: function() {
      if (self.animating) return;
      self.animating = true;
      requestAnimationFrame(self.frame);
    },

    frame: function() {
      if (self.others.size === 0 || !settings.board.cursors.show.get()) {
        self.animating = false;
        return;
      }
      const scale = Math.abs(board.getScale());
      self.others.forEach(function(c) {
        // glide a third of the way each frame: ~100 ms to settle, smooth at 4 updates/s
        c.sx += (c.x - c.sx) / 3;
        c.sy += (c.y - c.sy) / 3;
        const p = board.toScreen(c.sx + 0.5, c.sy + 0.5);
        c.el.style.transform = 'translate(' + p.x.toFixed(1) + 'px, ' + p.y.toFixed(1) + 'px)';
        c.el.classList.toggle('far', scale < 1.5);
      });
      requestAnimationFrame(self.frame);
    }
  };

  return {
    webinit: self.webinit
  };
})();
