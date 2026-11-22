import { Router } from 'express';
import { bookingController } from '../controller/booking.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { adminOnly, adminOrCustomer, staffOnly, customerOnly } from '../middleware/role.middleware';
import { idempotencyMiddleware } from '../middleware/idempotency.middleware';
import { verifiedStaff } from '../middleware/verifiedStaff.middleware';

const router = Router();

router.post('/', authenticateToken, idempotencyMiddleware, bookingController.create);
router.post('/emergency-sos', authenticateToken, adminOrCustomer, bookingController.emergencySos);
router.get('/', authenticateToken, bookingController.list);
router.get('/:id', authenticateToken, bookingController.getById);
router.patch('/:id/confirm', authenticateToken, adminOnly, bookingController.confirm);
router.patch('/:id/cancel', authenticateToken, adminOrCustomer, bookingController.cancel);
router.patch('/:id/reschedule', authenticateToken, adminOrCustomer, bookingController.reschedule);
router.post('/:id/assignments', authenticateToken, adminOnly, bookingController.assignStaff);
router.get('/:id/visits', authenticateToken, bookingController.getVisits);

// Doctor booking flow
router.patch('/:id/doctor-accept', authenticateToken, staffOnly, verifiedStaff, bookingController.doctorAccept);
router.patch('/:id/doctor-propose-time', authenticateToken, staffOnly, verifiedStaff, bookingController.doctorProposeTime);
router.patch('/:id/customer-accept-time', authenticateToken, customerOnly, bookingController.customerAcceptTime);
router.patch('/:id/customer-decline-time', authenticateToken, customerOnly, bookingController.customerDeclineTime);

export default router;
