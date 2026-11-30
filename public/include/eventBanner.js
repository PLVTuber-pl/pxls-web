// PLVTuber Pixelki: shows when placing is open, from the `event` field of /info
// (the backend follows the current Pixelki event in PLVTuber admin). Polish only, like the event.
module.exports.eventBanner = (function() {
  const REFRESH_MS = 60 * 1000;

  const self = {
    element: null,
    event: null,
    tick: null,

    webinit: function(data) {
      self.element = crel('div', { id: 'event-banner', role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(self.element);
      self.update(data.event);
      setInterval(() => {
        $.get('/info', (info) => self.update(info.event));
      }, REFRESH_MS);
    },

    update: function(event) {
      self.event = event || null;
      clearInterval(self.tick);
      self.render();
      if (self.event && self.event.state === 'not_started' && self.event.startsAt) {
        self.tick = setInterval(self.render, 1000);
      }
    },

    render: function() {
      const event = self.event;
      if (!event || event.state === 'open') {
        self.element.classList.remove('visible');
        return;
      }
      let text;
      if (event.state === 'not_started' && event.startsAt) {
        const ms = Date.parse(event.startsAt) - Date.now();
        if (ms <= 0) {
          // The backend opens within its refresh interval; ask again shortly.
          text = 'Pixelki zaraz się zaczną!';
          clearInterval(self.tick);
          setTimeout(() => $.get('/info', (info) => self.update(info.event)), 5000);
        } else {
          text = `Pixelki startują za ${self.duration(ms)} (${self.formatDate(event.startsAt)}). Do tego czasu nie da się stawiać pikseli.`;
        }
      } else if (event.state === 'ended') {
        text = 'Pixelki dobiegły końca. Dziękujemy za udział! Płótno zostaje do oglądania.';
      } else {
        text = 'Płótno jest teraz zamknięte.';
      }
      self.element.textContent = text;
      self.element.classList.add('visible');
    },

    duration: function(ms) {
      const s = Math.floor(ms / 1000);
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      const pad = (n) => String(n).padStart(2, '0');
      return (d > 0 ? `${d} d ` : '') + `${pad(h)}:${pad(m)}:${pad(sec)}`;
    },

    formatDate: function(iso) {
      return new Date(iso).toLocaleString('pl-PL', {
        timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
      });
    }
  };

  return {
    webinit: self.webinit
  };
})();
