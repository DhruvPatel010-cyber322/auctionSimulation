import express from 'express';
import {
    createProposal,
    getProposals,
    updateProposalStatus,
    getCompletedTrades,
    counterProposal,
    cancelProposal,
    getAdminTrades,
    adminCancelProposal
} from '../controllers/tradeController.js';
import { toggleTrading } from '../controllers/auctionController.js';
import { adminOnly } from '../middleware/auth.js';

const router = express.Router();

router.get('/completed', getCompletedTrades);
router.post('/proposal', createProposal);
router.get('/proposals/:teamId', getProposals);
router.put('/proposal/:proposalId', updateProposalStatus);
router.post('/proposal/:proposalId/counter', counterProposal);
router.post('/proposal/:proposalId/cancel', cancelProposal);

router.post('/toggle', adminOnly, toggleTrading);
router.get('/admin/list', adminOnly, getAdminTrades);
router.post('/admin/proposal/:proposalId/cancel', adminOnly, adminCancelProposal);

export default router;
