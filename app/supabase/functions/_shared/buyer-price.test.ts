// deno run supabase/functions/_shared/buyer-price.test.ts
import { buyerPrice } from './marketplace-public.ts';
const eq = (n: string, g: unknown, w: unknown) => { if (g !== w) { console.log('FAIL', n, g, w); Deno.exit(1); } };
eq('marketed wins', buyerPrice(210000, 190000), 210000);
eq('contract + 20K when no marketed', buyerPrice(null, 105000), 125000);
eq('string amounts', buyerPrice(null, '105000.0'), 125000);
eq('nothing set', buyerPrice(null, null), null);
eq('zero marketed falls back', buyerPrice(0, 95000), 115000);
console.log('buyer price ok');
