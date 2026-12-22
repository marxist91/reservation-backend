// Utilise l'unique middleware JWT durci pour toutes les routes historiques.
const authenticateToken = require('../middlewares/authMiddleware');

// Middleware de vérification du rôle admin
const requireAdmin = (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ error: 'Accès administrateur requis' });
    }
};

// Middleware de vérification des permissions
const hasPermission = (permission) => {
    return (req, res, next) => {
        if (req.user && req.user.permissions && req.user.permissions.includes(permission)) {
            next();
        } else {
            res.status(403).json({ error: `Permission requise: ${permission}` });
        }
    };
};

module.exports = {
    authenticateToken,
    requireAdmin,
    hasPermission
};
