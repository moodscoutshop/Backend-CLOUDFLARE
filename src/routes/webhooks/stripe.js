/**
 * Stripe Webhook Router
 * POST /api/webhooks/stripe
 * 
 * Signature verification requires express.raw({ type: 'application/json' }) middleware.
 */
import { Hono } from 'hono';
import stripeService from '../../services/stripe-service.js';

function createStripeWebhookRouter(getClient) {
  const router = new Hono();

  router.post('/', async (c) => {
    const sig = req.headers['stripe-signature'];
    let event;

    try {
      if (process.env.STRIPE_WEBHOOK_SECRET && sig) {
        event = stripeService.constructWebhookEvent((await c.req.json().catch(()=>({}))), sig);
      } else {
        // Fallback for local development testing without webhook secret
        event = typeof (await c.req.json().catch(()=>({}))) === 'string' ? JSON.parse((await c.req.json().catch(()=>({})))) : (await c.req.json().catch(()=>({})));
      }
    } catch (err) {
      console.error('❌ Stripe Webhook Signature Verification Error:', err.message);
      return c.text(`Webhook Error: ${err.message}`, 400);
    }

    console.log(`⚡ Stripe Webhook Event Received: ${event.type}`);

    const client = c.env.DB;
    try {
      switch (event.type) {
        case 'transfer.created': {
          const transfer = event.data.object;
          const withdrawalId = transfer.metadata?.withdrawal_id;
          if (withdrawalId) {
            await client.query(
              `UPDATE withdrawal_requests
               SET status = 'completed', stripe_transfer_id = $1, processed_at = NOW()
               WHERE id = $2`,
              [transfer.id, parseInt(withdrawalId)]
            );
          }
          break;
        }

        case 'payout.paid': {
          const payout = event.data.object;
          console.log(`✅ Stripe Payout Paid: ${payout.id} ($${(payout.amount / 100).toFixed(2)})`);
          break;
        }

        case 'payout.failed': {
          const payout = event.data.object;
          const failureReason = payout.failure_message || 'Payout failed';
          console.error(`❌ Stripe Payout Failed: ${payout.id} - ${failureReason}`);
          break;
        }

        case 'payment_intent.succeeded': {
          const intent = event.data.object;
          console.log(`💰 Stripe PaymentIntent Succeeded: ${intent.id}`);
          break;
        }

        default:
          console.log(`Unhandled event type ${event.type}`);
      }

      c.json({ received: true });
    } catch (error) {
      console.error('❌ Webhook Handler DB error:', error.message);
      c.text('Webhook DB handling error', 500);
    } finally {
      
    }
  });

  export default router;


