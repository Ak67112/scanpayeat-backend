import { Router, Request, Response, NextFunction } from 'express';
import { branchService } from './branch.service';
import { customizationService } from './customization.service';
import { offerService } from './offer.service';
import { sendSuccess } from '../../utils/response';
import { upload } from '../../utils/uploader';
import { AppError } from '../../middleware/error.middleware';

const router = Router();

function getBranchParam(req: Request): string | undefined {
  const headerVal = req.headers['x-branch-id'];
  const queryVal = req.query?.branchId;
  const bodyVal = req.body?.branchId;
  const val = bodyVal ?? queryVal ?? (Array.isArray(headerVal) ? headerVal[0] : headerVal);
  return val !== undefined && val !== null && val !== '' ? String(val) : undefined;
}

// ================= BRANCH MANAGEMENT =================
router.get('/branches', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await branchService.listBranches(req.shopId!);
    sendSuccess(res, result, 'Branches retrieved successfully', 200);
  } catch (err) {
    next(err);
  }
});

router.post('/branches', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const branch = await branchService.createBranch(req.shopId!, req.body);
    sendSuccess(res, { branch }, 'Branch created successfully', 201);
  } catch (err) {
    next(err);
  }
});

router.patch('/branches/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const branch = await branchService.updateBranch(req.shopId!, parseInt(req.params.id, 10), req.body);
    sendSuccess(res, { branch }, 'Branch updated successfully', 200);
  } catch (err) {
    next(err);
  }
});

router.put('/common-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const commonSettings = await branchService.updateCommonSettings(req.shopId!, req.body);
    sendSuccess(res, { commonSettings }, 'Common settings updated', 200);
  } catch (err) {
    next(err);
  }
});

// ================= PACKING CHARGES =================
router.get('/packing-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await branchService.getPackingSettings(req.shopId!, getBranchParam(req));
    sendSuccess(res, { settings }, 'Packing settings retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.put('/packing-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await branchService.updatePackingSettings(req.shopId!, getBranchParam(req), req.body);
    sendSuccess(res, { settings }, 'Packing settings updated', 200);
  } catch (err) {
    next(err);
  }
});

// ================= TABLE PRE-BOOKING SETTINGS =================
router.get('/booking-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await branchService.getBookingSettings(req.shopId!, getBranchParam(req));
    sendSuccess(res, { settings }, 'Booking settings retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.put('/booking-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await branchService.updateBookingSettings(req.shopId!, getBranchParam(req), req.body);
    sendSuccess(res, { settings }, 'Booking settings updated', 200);
  } catch (err) {
    next(err);
  }
});

// ================= TABLE & PHOTO MANAGEMENT =================
router.get('/tables', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await branchService.listTables(req.shopId!, getBranchParam(req));
    sendSuccess(res, result, 'Tables retrieved successfully', 200);
  } catch (err) {
    next(err);
  }
});

router.patch('/tables/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const table = await branchService.updateTable(req.shopId!, parseInt(req.params.id, 10), req.body);
    sendSuccess(res, { table }, 'Table updated successfully', 200);
  } catch (err) {
    next(err);
  }
});

router.post(
  '/tables/:id/photo',
  upload.single('photo'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) throw new AppError('No photo file provided', 400);
      const table = await branchService.uploadTablePhoto(req.shopId!, parseInt(req.params.id, 10), req.file);
      sendSuccess(res, { table }, 'Table photo uploaded successfully', 200);
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/tables/:id/photo', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const table = await branchService.deleteTablePhoto(req.shopId!, parseInt(req.params.id, 10));
    sendSuccess(res, { table }, 'Table photo deleted successfully', 200);
  } catch (err) {
    next(err);
  }
});

// ================= CUSTOMIZATION GROUPS & OPTIONS =================
router.get('/customizations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const groups = await customizationService.listGroups(req.shopId!, getBranchParam(req));
    sendSuccess(res, { groups }, 'Customization groups retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.post('/customizations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const group = await customizationService.createGroup(req.shopId!, getBranchParam(req), req.body);
    sendSuccess(res, { group }, 'Customization group created', 201);
  } catch (err) {
    next(err);
  }
});

router.patch('/customizations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const group = await customizationService.updateGroup(req.shopId!, parseInt(req.params.id, 10), req.body);
    sendSuccess(res, { group }, 'Customization group updated', 200);
  } catch (err) {
    next(err);
  }
});

router.delete('/customizations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await customizationService.deleteGroup(req.shopId!, parseInt(req.params.id, 10));
    sendSuccess(res, null, 'Customization group deleted', 200);
  } catch (err) {
    next(err);
  }
});

router.post('/customizations/:groupId/options', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const option = await customizationService.addOption(req.shopId!, parseInt(req.params.groupId, 10), req.body);
    sendSuccess(res, { option }, 'Option added', 201);
  } catch (err) {
    next(err);
  }
});

router.patch('/customizations/options/:optionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const option = await customizationService.updateOption(req.shopId!, parseInt(req.params.optionId, 10), req.body);
    sendSuccess(res, { option }, 'Option updated', 200);
  } catch (err) {
    next(err);
  }
});

router.delete('/customizations/options/:optionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await customizationService.deleteOption(req.shopId!, parseInt(req.params.optionId, 10));
    sendSuccess(res, null, 'Option deleted', 200);
  } catch (err) {
    next(err);
  }
});

router.put('/products/:id/customizations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const groupIds = Array.isArray(req.body?.groupIds) ? req.body.groupIds.map(Number) : [];
    const linked = await customizationService.setProductCustomizations(
      req.shopId!,
      parseInt(req.params.id, 10),
      groupIds
    );
    sendSuccess(res, { customizationGroups: linked }, 'Product customizations updated', 200);
  } catch (err) {
    next(err);
  }
});

// ================= OFFERS & DISCOUNTS =================
router.get('/offers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const offers = await offerService.listShopOffers(req.shopId!, getBranchParam(req));
    sendSuccess(res, { offers }, 'Offers retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.post('/offers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const offer = await offerService.createOffer(req.shopId!, getBranchParam(req), req.body);
    sendSuccess(res, { offer }, 'Offer created', 201);
  } catch (err) {
    next(err);
  }
});

router.patch('/offers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const offer = await offerService.updateOffer(req.shopId!, parseInt(req.params.id, 10), req.body);
    sendSuccess(res, { offer }, 'Offer updated', 200);
  } catch (err) {
    next(err);
  }
});

router.delete('/offers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await offerService.deleteOffer(req.shopId!, parseInt(req.params.id, 10));
    sendSuccess(res, null, 'Offer deleted', 200);
  } catch (err) {
    next(err);
  }
});

export default router;
