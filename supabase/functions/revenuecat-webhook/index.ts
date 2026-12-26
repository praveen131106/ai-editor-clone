/**
 * RevenueCat webhook — keeps the database subscription state in sync.
 *
 * Setup:
 *   1. Deploy: `supabase functions deploy revenuecat-webhook`
 *   2. In RevenueCat dashboard → Integrations → Webhooks, add:
 *        URL: https://<project>.supabase.co/functions/v1/revenuecat-webhook
 *        Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>
 *   3. Set the secret in Supabase: supabase secrets set REVENUECAT_WEBHOOK_SECRET=<your-secret>
 *
 * This function listens for subscription lifecycle events and updates
 * the profiles.plan_type column so server-side code always has fresh state.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ACTIVE_EVENTS = new Set([
    'INITIAL_PURCHASE',
    'RENEWAL',
    'PRODUCT_CHANGE',
    'UNCANCELLATION',
])

// Only EXPIRATION ends access. CANCELLATION means auto-renew was switched off (the user
// has paid until the period ends), and BILLING_ISSUE can still recover.
const INACTIVE_EVENTS = new Set([
    'EXPIRATION',
])

Deno.serve(async (req: Request) => {
    // Validate Authorization header
    const secret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET')
    if (!secret) {
        // Refuse instead of skipping the check: otherwise anyone who finds this URL
        // could give themselves the premium plan.
        console.error('REVENUECAT_WEBHOOK_SECRET is not set')
        return new Response('Webhook is not configured', { status: 500 })
    }
    const auth = req.headers.get('Authorization') ?? ''
    if (auth !== `Bearer ${secret}`) {
        return new Response('Unauthorized', { status: 401 })
    }

    let body: Record<string, any>
    try {
        body = await req.json()
    } catch {
        return new Response('Bad request', { status: 400 })
    }

    const event = body?.event
    const appUserId: string | undefined = event?.app_user_id

    if (!appUserId || !event?.type) {
        return new Response('OK', { status: 200 })
    }

    const supabase = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const isPremium = ACTIVE_EVENTS.has(event.type)
    const isInactive = INACTIVE_EVENTS.has(event.type)

    if (isPremium || isInactive) {
        const { error } = await supabase
            .from('profiles')
            .update({ plan_type: isPremium ? 'premium' : 'free' })
            .eq('id', appUserId)
        if (error) {
            // A non-200 answer makes RevenueCat send the event again
            console.error('Plan update failed:', error.message)
            return new Response('Database error', { status: 500 })
        }
    }

    return new Response('OK', { status: 200 })
})
