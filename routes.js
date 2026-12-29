const express = require("express");
const router = express.Router()

router.use('/user', require('./controller/staff/staff/staff.routes'));
router.use('/role', require('./controller/staff/role/role.routes'));
router.use('/lorry', require('./controller/lorry/lorry.routes'));
router.use('/assignlorry', require('./controller/assignlorry/assignLorry.routes'));
router.use('/destination', require('./controller/destination/destination.routes'));
router.use('/heldup', require('./controller/heldup/heldup.routes'));
router.use('/outhire', require('./controller/outhire/outhire.routes'));
router.use('/buyer', require('./controller/buyer/buyer.routes'));
router.use('/shipping-line', require('./controller/shippingLine/shippingLine.routes'));
router.use('/importer', require('./controller/importer/importer.routes'));
router.use('/item', require('./controller/item/item.routes'));
router.use('/advance', require('./controller/advance/advance.routes'));
router.use('/staff-member', require('./controller/staffMember/staffMember.routes'));
router.use('/attendance', require('./controller/attendance/attendance.routes'));
router.use('/dashboard', require('./controller/dashboard/dashboad.routes'));
router.use('/logs', require('./controller/log/log.routes'));
router.use('/note', require('./controller/note/note.routes'));
router.use('/integration', require('./controller/integration/integration.routes'));

module.exports = router;