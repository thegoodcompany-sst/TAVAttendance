import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { DEMO_COOKIE, parseDemoStart } from '@/lib/demo/constants'

export async function proxy(request: NextRequest) {
  if (parseDemoStart(request.cookies.get(DEMO_COOKIE)?.value) !== null) {
    if (request.nextUrl.pathname === '/login') {
      return NextResponse.redirect(new URL('/', request.url))
    }
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  function redirect(path: string) {
    const response = NextResponse.redirect(new URL(path, request.url))
    for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie)
    return response
  }

  const { pathname } = request.nextUrl
  if (pathname === '/login') {
    // A revoked token can still have valid claims. Check the user once to
    // avoid bouncing between login and the protected layout.
    const result = await supabase.auth.getUser().catch(() => null)
    return result?.data?.user && !result.error ? redirect('/') : supabaseResponse
  }

  const publicPath = pathname === '/set-password' || pathname === '/privacy' || pathname.startsWith('/auth/')
  const verification = supabase.auth.getClaims()
  if (publicPath) {
    // Forward any cookie updates even if the refresh fails.
    await verification.catch(() => null)
    return supabaseResponse
  }

  const { data, error } = await verification
  return error || !data?.claims ? redirect('/login') : supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif)$).*)'],
}
