const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const verifyRole = require('../middlewares/verifyRole');

// Cette ancienne route est conservée temporairement pour répondre proprement
// aux anciens clients. L'historique d'audit ne peut plus être supprimé en masse.
router.delete('/admin/history/clear', authMiddleware, verifyRole(['admin']), (req, res) => {
  return res.status(410).json({
    success: false,
    message: "La suppression globale de l'historique est désactivée. Appliquez la politique de conservation prévue."
  });
});

module.exports = router;
