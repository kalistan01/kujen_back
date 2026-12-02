const express = require("express");
const router = express.Router();
const assignLorryController = require("./assignLorry.controller");
const containerDocument = require("./containerDocument.controller");
const otReceipt = require("./otReceipt.controller");
const assignmentExport = require("./assignmentExport.controller");
const { checkToken } = require("../../middleware/token");
const { loadAuthRole, requireCan, requireAny } = require("../../middleware/rbac");

const withRole = [checkToken, loadAuthRole];
const viewAssignment = [...withRole, requireAny([5, 8, 16, 17, 18, 19])];
const addAssignment = [...withRole, requireCan(5)];
const editAssignment = [...withRole, requireCan(16)];
const addContainer = [...withRole, requireCan(18)];
const editContainer = [...withRole, requireCan(19)];
const viewContainers = [...withRole, requireCan(17)];
const viewOtReceipts = [...withRole, requireAny([72, 73, 74])];
const addOtReceipts = [...withRole, requireCan(73)];
const editOtReceipts = [...withRole, requireCan(74)];
// 76 = Edit BL Charges (admin always; other roles must be granted it).
const editBlCharges = [...withRole, requireCan(76)];

router
  .post("/", ...addAssignment, assignLorryController.createAssignLorry)
  .get("/", ...viewAssignment, assignLorryController.getAllAssignLorries);
router.get(
  "/export/pdf",
  ...viewAssignment,
  assignmentExport.exportAssignmentsPdf
);
router.get(
  "/export/excel",
  ...viewAssignment,
  assignmentExport.exportAssignmentsExcel
);
router.post(
  "/export/containers/pdf",
  ...viewContainers,
  assignmentExport.exportSelectedContainersPdf
);
router.get("/next-voc", ...viewAssignment, assignLorryController.getNextVocNo);
router.get(
  "/fcl-extended",
  ...viewContainers,
  assignLorryController.getFclExtended
);
router.get("/ot-receipts", ...viewOtReceipts, otReceipt.listOtReceipts);
router.get(
  "/:id/export/pdf",
  ...viewAssignment,
  assignmentExport.exportAssignmentPdf
);
router.get(
  "/:id/export/excel",
  ...viewAssignment,
  assignmentExport.exportAssignmentExcel
);
router
  .get("/:id", ...viewAssignment, assignLorryController.getAssignLorryByIds)
  .delete("/:id", ...editAssignment, assignLorryController.deleteAssignLorry)
  .patch("/:id", ...editAssignment, assignLorryController.updateBasicinfo);
router.patch(
  "/:id/bl-charges",
  ...editBlCharges,
  assignLorryController.updateBlCharges
);
router.patch(
  "/:id/pay-balances",
  ...editContainer,
  assignLorryController.payContainersBalance
);
router.post("/:id/containers", ...addContainer, assignLorryController.addContainer);
router.post(
  "/:id/containers/:containerId/documents",
  ...editContainer,
  containerDocument.uploadContainerDocument
);
router.get(
  "/:id/containers/:containerId/documents/:docId",
  ...viewAssignment,
  containerDocument.getContainerDocument
);
router.delete(
  "/:id/containers/:containerId/documents/:docId",
  ...editContainer,
  containerDocument.deleteContainerDocument
);
router.post("/:id/ot-receipts", ...addOtReceipts, otReceipt.createOtReceipt);
router.patch(
  "/:id/ot-receipts/:receiptId",
  ...editOtReceipts,
  otReceipt.updateOtReceipt
);
router.get(
  "/:id/ot-receipts/:receiptId/file",
  ...viewOtReceipts,
  otReceipt.getOtReceiptFile
);
router
  .delete("/:id/containers/:containerId", ...editContainer, assignLorryController.removeContainer)
  .patch(
    "/:id/containers/:containerId",
    ...editContainer,
    assignLorryController.updatedContainerStatus
  )
  .patch(
    "/:id/containers/:containerId/balance",
    ...editContainer,
    assignLorryController.payContainerBalance
  )
  .patch(
    "/:id/containers/:containerId/revoke-balance",
    ...editContainer,
    assignLorryController.revokeContainerBalance
  )
  .put(
    "/:id/containers/:containerId",
    ...editContainer,
    assignLorryController.updateContainerDetails
  );

module.exports = router;
