'use client'

import { useEffect, useRef, useState } from 'react'
import { Link } from '@/components/link'
import { usePathname } from 'next/navigation'
import {
  Activity, BookOpen, CalendarDays, ChartNoAxesCombined, ChevronDown, ClipboardList, Download,
  FileCheck2, FileText, Flag, HeartPulse, Menu, MessagesSquare, ScanLine,
  Settings, ShieldAlert, Trophy, Users, UsersRound, X, type LucideIcon,
} from 'lucide-react'
import { Brand } from '@/components/brand'
import { DemoBadge } from '@/components/demo/demo-badge'
import { SignOutButton } from '@/components/sign-out-button'
import { cn } from '@/lib/utils'
import { Avatar } from './avatar'

type SidebarProps = {
  userName: string
  isSuperadmin: boolean
  showAwards: boolean
  showHealth: boolean
  demo: boolean
}

type Destination = [href: string, label: string, icon: LucideIcon, visible?: boolean]

function Navigation({ userName, isSuperadmin, showAwards, showHealth, demo, close }: SidebarProps & { close?: () => void }) {
  const pathname = usePathname()
  const sections: [string, Destination[]][] = [
    ['Attendance', [
      ['/', 'Today', CalendarDays],
      ['/overview', 'Overview', ClipboardList],
      ['/mobile/sign-in', 'Sign-in board', ScanLine],
      ['/mobile/classes', 'Classes', BookOpen],
    ]],
    ['Students & families', [
      ['/students', 'Students', UsersRound],
      ['/messages', 'Messages', MessagesSquare],
      ['/result-slips', 'Result slips', FileText],
      ['/awards', 'Awards', Trophy, showAwards],
    ]],
    ['Centre', [
      ['/analytics', 'Analytics', ChartNoAxesCombined],
      ['/activity', 'Activity', Activity],
      ['/corrections', 'Corrections', FileCheck2],
      ['/users', 'Users', Users],
      ['/health', 'App health', HeartPulse, showHealth],
    ]],
    ['Administration', [
      ['/api/export', 'Export all data', Download, isSuperadmin],
      ['/feature-flags', 'Feature flags', Flag, isSuperadmin],
      ['/danger', 'Data wipe', ShieldAlert, isSuperadmin],
    ]],
  ]

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-5 pt-4 pb-3">
        <Link href="/" onNavigate={pathname === '/' ? close : undefined} className="inline-flex rounded-lg" aria-label="TAVA Attendance home">
          <Brand />
        </Link>
        {close && (
          <button type="button" aria-label="Close menu" className="grid size-11 place-items-center rounded-lg hover:bg-muted" onClick={close}>
            <X size={21} aria-hidden="true" />
          </button>
        )}
      </div>
      <nav aria-label="Main" className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 py-2">
        {sections.map(([heading, links]) => {
          const visible = links.filter(([, , , show]) => show !== false)
          if (!visible.length) return null
          const items = (
            <ul className="space-y-0.5">
              {visible.map(([href, label, Icon]) => {
                const current = pathname === href || (href !== '/' && pathname.startsWith(href + '/'))
                const classes = cn(
                  'flex min-h-11 items-center gap-3 rounded-[10px] px-3 py-1.5 text-sm transition-colors lg:pointer-fine:min-h-[clamp(2.125rem,4.3dvh,2.625rem)]',
                  current ? 'bg-brand-soft font-bold text-brand' : 'font-medium text-[#384c68] hover:bg-muted hover:text-brand-ink',
                )
                const content = <><Icon size={18} strokeWidth={current ? 2.3 : 1.9} aria-hidden="true" />{label}</>
                return (
                  <li key={href}>
                    {href === '/api/export' ? <a href={href} className={classes}>{content}</a> : (
                      <Link href={href} className={classes} aria-current={current ? 'page' : undefined} onNavigate={pathname === href ? close : undefined}>
                        {content}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          )
          if (heading === 'Administration') {
            return (
              <details key={heading} className="group" open={visible.some(([href]) => href === pathname)}>
                <summary className="flex min-h-11 list-none items-center gap-3 rounded-[10px] px-3 text-sm font-semibold text-muted-foreground hover:bg-muted [&::-webkit-details-marker]:hidden">
                  <Settings size={18} aria-hidden="true" />
                  {heading}
                  <ChevronDown size={16} className="ml-auto group-open:rotate-180" aria-hidden="true" />
                </summary>
                {items}
              </details>
            )
          }
          return (
            <div key={heading}>
              <p className="mb-1 px-3 text-xs font-semibold text-muted-foreground">{heading}</p>
              {items}
            </div>
          )
        })}
      </nav>
      <div className="shrink-0 border-t px-5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {demo && <DemoBadge />}
        <div className="flex items-center gap-3 pt-2">
          <Avatar size="sm" name={userName} />
          <div className="min-w-0">
            <p title={userName} className="truncate text-sm font-bold">{userName}</p>
            <p className="text-xs text-muted-foreground">{isSuperadmin ? 'Superadmin' : 'Admin'}</p>
          </div>
        </div>
        <div className="-ml-2"><SignOutButton /></div>
      </div>
    </>
  )
}

export function Sidebar(props: SidebarProps) {
  const drawer = useRef<HTMLDialogElement>(null)
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    drawer.current?.close()
  }, [pathname])

  useEffect(() => {
    if (!open) return
    const dialog = drawer.current!
    dialog.showModal()
    const desktop = window.matchMedia('(min-width: 64rem)')
    function close() { dialog.close() }
    desktop.addEventListener('change', close)
    return () => desktop.removeEventListener('change', close)
  }, [open])

  return (
    <>
      <aside className="sticky top-0 hidden h-dvh w-58 shrink-0 flex-col border-r bg-white lg:flex print:hidden">
        <Navigation {...props} />
      </aside>
      <header className="sticky top-0 z-30 flex min-h-15 items-center gap-2 border-b bg-white px-4 lg:hidden print:hidden">
        <Link href="/" className="mr-auto inline-flex rounded-lg"><Brand /></Link>
        {props.demo && <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950">Demo</span>}
        <button
          type="button"
          aria-label="Open menu"
          aria-controls="main-menu"
          aria-expanded={open}
          aria-haspopup="dialog"
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted"
          onClick={() => setOpen(true)}
        >
          <Menu size={23} aria-hidden="true" />
        </button>
      </header>
      <dialog
        ref={drawer}
        id="main-menu"
        aria-label="Navigation"
        onClose={() => setOpen(false)}
        onClick={e => { if (e.target === e.currentTarget) drawer.current?.close() }}
        className="m-0 h-dvh max-h-dvh w-80 max-w-[94vw] bg-white text-brand-ink shadow-xl backdrop:bg-brand-ink/45"
      >
        {open && <div className="flex h-full flex-col">
          <Navigation {...props} close={() => drawer.current?.close()} />
        </div>}
      </dialog>
    </>
  )
}
