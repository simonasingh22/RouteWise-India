const AuditLog = require('../modules/auditLogs/AuditLog.model');

/**
 * Record an audit log entry in MongoDB
 * Non-blocking: logs any error silently without halting user transactions
 */
const logAuditAction = async ({
  req,
  action,
  entityType,
  entityId = null,
  details = {},
  userId = null,
  userName = 'System',
  userRole = 'system',
}) => {
  try {
    const user = req?.user;
    await AuditLog.create({
      userId: userId || (user ? user._id : null),
      userName: user ? user.name : userName,
      userRole: user ? user.role : userRole,
      action,
      entityType,
      entityId: entityId ? String(entityId) : null,
      details,
      ipAddress: req ? (req.ip || req.socket?.remoteAddress || null) : null,
      userAgent: req ? req.headers?.['user-agent'] : null,
      timestamp: new Date(),
    });
    return true;
  } catch (err) {
    console.error(`AuditLog writing failed (${err?.name || 'Error'}).`);
    return false;
  }
};

module.exports = { logAuditAction };
