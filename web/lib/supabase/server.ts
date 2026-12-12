import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { cache } from 'react'
import { getDemoClient } from '@/lib/demo/state'

type CookieStore = Awaited<ReturnType<typeof cookies>>
type ServerClient = ReturnType<typeof createRealClient>

// React's cache is scoped to a Server Component render. No cookie-bound client
// or authorization result is reused on a subsequent request.
export const createClient = cache(async (): Promise<ServerClient> => {
  // Demo mode (signed in as the demo email): every query is answered by the
  // in-memory demo emulator. It has no network access, so the real database is
  // never read or written. See lib/demo/.
  const demo = await getDemoClient()
  if (demo) return demo as unknown as ServerClient

  return createRealClient(await cookies())
})

export const getVerifiedUser = cache((supabase: ServerClient) => supabase.auth.getUser())

function createRealClient(cookieStore: CookieStore) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Server Component — cookie writes are handled by middleware
          }
        },
      },
    }
  )
}
