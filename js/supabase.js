const SUPABASE_URL = 'https://csmxaxbhmygrcorfmycf.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_1fuJ4FMlP20TM4seCiXFMQ_k3EnxkrK';

export const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
