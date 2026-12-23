import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireAdmin } from '../middleware/authMiddleware';

const router = Router();

router.get('/analytics', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const db = mongoose.connection.db;
    if (!db) {
      res.status(500).json({ success: false, message: 'Database not connected.' });
      return;
    }

    const [userAgg, productAgg, orderAgg, txAgg] = await Promise.all([
      db
        .collection('user')
        .aggregate([
          {
            $addFields: {
              roleNorm: { $toLower: { $trim: { input: { $ifNull: ['$role', 'customer'] } } } },
            },
          },
          {
            $facet: {
              customers: [{ $match: { roleNorm: 'customer' } }, { $count: 'count' }],
              managers: [
                {
                  $match: {
                    roleNorm: { $in: ['manager', 'store_manager', 'store manager'] },
                  },
                },
                { $count: 'count' },
              ],
            },
          },
        ])
        .toArray(),

      db
        .collection('products')
        .aggregate([
          {
            $facet: {
              total: [{ $count: 'count' }],
              stores: [
                {
                  $group: {
                    _id: {
                      $cond: [
                        { $ifNull: ['$storeId', false] },
                        { $toString: '$storeId' },
                        { $toLower: { $trim: { input: { $ifNull: ['$storeName', ''] } } } },
                      ],
                    },
                  },
                },
                { $match: { _id: { $ne: '' } } },
                { $count: 'count' },
              ],
            },
          },
        ])
        .toArray(),

      db
        .collection('orders')
        .aggregate([
          {
            $facet: {
              total: [{ $count: 'count' }],
              buckets: [
                {
                  $addFields: {
                    statusLower: { $toLower: { $ifNull: ['$orderStatus', 'pending'] } },
                  },
                },
                {
                  $group: {
                    _id: {
                      $switch: {
                        branches: [
                          {
                            case: { $in: ['$statusLower', ['delivered', 'completed']] },
                            then: 'delivered',
                          },
                          {
                            case: { $in: ['$statusLower', ['cancelled', 'canceled']] },
                            then: 'cancelled',
                          },
                          { case: { $eq: ['$statusLower', 'pending'] }, then: 'pending' },
                        ],
                        default: 'active',
                      },
                    },
                    count: { $sum: 1 },
                  },
                },
              ],
            },
          },
        ])
        .toArray(),

      db
        .collection('transactions')
        .aggregate([
          { $match: { status: { $regex: /^paid$/i } } },
          {
            $group: {
              _id: null,
              paidRevenue: { $sum: { $ifNull: ['$amount', 0] } },
            },
          },
        ])
        .toArray(),
    ]);

    const orderBuckets = new Map<string, number>(
      (orderAgg[0]?.buckets || []).map((b: { _id: string; count: number }) => [
        String(b._id),
        Number(b.count || 0),
      ])
    );

    res.json({
      success: true,
      source: 'mongodb-aggregation',
      stats: {
        customerCount: Number(userAgg[0]?.customers?.[0]?.count || 0),
        managerCount: Number(userAgg[0]?.managers?.[0]?.count || 0),
        storeCount: Number(productAgg[0]?.stores?.[0]?.count || 0),
        productCount: Number(productAgg[0]?.total?.[0]?.count || 0),
        orderCount: Number(orderAgg[0]?.total?.[0]?.count || 0),
        pendingOrders: orderBuckets.get('pending') || 0,
        activeOrders: orderBuckets.get('active') || 0,
        deliveredOrders: orderBuckets.get('delivered') || 0,
        cancelledOrders: orderBuckets.get('cancelled') || 0,
        paidRevenue: Number(txAgg[0]?.paidRevenue || 0),
      },
    });
  } catch (err) {
    console.error('Admin analytics aggregation failed:', err);
    res.status(500).json({ success: false, message: 'Failed to aggregate admin analytics.' });
  }
});

export default router;