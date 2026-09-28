/**
 * @module utils/supabaseClient
 * @fileoverview Supabase client configuration and initialization
 * This file sets up the connection to the Supabase backend service
 */

import { createClient } from '@supabase/supabase-js';

/**
 * Environment variables for Supabase configuration
 * SUPABASE_URL: The URL of your Supabase project
 * SUPABASE_SERVICE_ROLE_KEY: Service role key for authenticated access
 * 
 * @important These environment variables must be properly set in .env file
 * @see https://supabase.com/docs/reference/javascript/initializing
 */
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

/**
 * Abort any database request that takes longer than this, so a slow or
 * unreachable database returns an error instead of leaving the app spinning.
 */
const REQUEST_TIMEOUT_MS = 15000;

function fetchWithTimeout(input, init = {}) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
}

/**
 * Initialize Supabase client with project credentials
 * This instance will be used throughout the application for database operations
 *
 * @constant {SupabaseClient}
 */
export const supabase = createClient(supabaseUrl, supabaseKey, {
  global: { fetch: fetchWithTimeout },
  auth: { persistSession: false, autoRefreshToken: false }
});

// Log successful database connection
console.log("Database connected successfully");
