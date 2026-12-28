const express = require('express');

/* GET /api/news — US, UK and euro area economic news from the people who publish it (see calendar/). Public, read-only, no user data. */
function createNewsRouter({ news }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    try {
      const list = await news.read();
      res.set('Cache-Control', 'public, max-age=20');
      return res.json(list);
    } catch (err) {
      console.error('[News] Could not build the list:', err.message);
      return res.status(503).json({ live: false, error: 'The news list cannot be reached right now.' });
    }
  });
  return router;
}
module.exports = { createNewsRouter };
