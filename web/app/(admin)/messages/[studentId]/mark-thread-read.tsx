'use client'

import { useEffect, useRef, useState } from 'react'
import { markThreadRead } from '@/app/actions/messages'

export function MarkThreadRead({ studentId, parentId }: { studentId: string; parentId: string }) {
  const attempted = useRef(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (attempted.current) return
    attempted.current = true
    void markThreadRead(studentId, parentId)
      .then(({ error }) => setFailed(Boolean(error)))
      .catch(() => setFailed(true))
  }, [studentId, parentId])

  if (!failed) return null
  return (
    <p role="status" className="notice notice-warning">
      We couldn’t mark these messages as read. Refresh the page to try again.
    </p>
  )
}
