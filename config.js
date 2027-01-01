// Public URL of the Socket.IO service running on the Oracle Cloud VM.
// Override this file during deployment; no database key belongs in the client.
window.ORACLE_GAME_URL = window.ORACLE_GAME_URL || "https://40-233-119-248.sslip.io";

// Google AdSense configuration. Keep this disabled until the site is approved
// and the publisher/slot IDs from AdSense are available.
window.APP_CONFIG = window.APP_CONFIG || {};
window.APP_CONFIG.ads = window.APP_CONFIG.ads || {
  enabled: false,
  provider: "adsense",
  client: "ca-pub-XXXXXXXXXXXXXXXX",
  slots: {
    home: "0000000000",
    room: "0000000000",
  },
};
