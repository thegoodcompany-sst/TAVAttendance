type Message = {
  id: string
  subject: string | null
  body: string
  sent_at: string
  is_from_parent: boolean
}

const timestamp = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'short',
})

export function MessageThread({
  messages, children, viewer, parentName,
}: {
  messages: Message[]
  children: React.ReactNode
} & ({ viewer: 'centre'; parentName: string } | { viewer: 'parent'; parentName?: never })) {
  return (
    <section className="panel" aria-label="Conversation">
      {messages.length === 0 ? (
        <p className="empty-state">
          {viewer === 'parent' ? 'Send your first message to TAVA below.' : 'No messages yet. Write to this parent below.'}
        </p>
      ) : (
        // Anchor the scroll area at the latest message while keeping the list in reading order.
        <div tabIndex={0} role="log" aria-label="Message history" className="flex max-h-[50svh] flex-col-reverse overflow-y-auto rounded-t-2xl">
          <ol className="panel-body shrink-0 space-y-4">
            {messages.map(message => {
              const outgoing = message.is_from_parent === (viewer === 'parent')
              const sender = message.is_from_parent ? (parentName ?? 'You') : 'TAVA'
              return (
                <li key={message.id} className={outgoing ? 'flex justify-end' : 'flex justify-start'}>
                  <div className="min-w-0 max-w-[90%] wrap-anywhere sm:max-w-[80%]">
                    <div className={`mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground ${outgoing ? 'justify-end' : ''}`}>
                      <span className="font-bold text-brand-ink">{sender}</span>
                      {message.sent_at && (
                        <time dateTime={message.sent_at} className="tabular-nums">{timestamp.format(new Date(message.sent_at))}</time>
                      )}
                    </div>
                    <div className={`rounded-2xl px-4 py-3 text-[0.9375rem] leading-relaxed ${outgoing
                      ? 'rounded-tr-sm bg-brand text-white'
                      : 'rounded-tl-sm bg-muted text-brand-ink'}`}>
                      {message.subject && <p className="mb-1 font-bold">{message.subject}</p>}
                      <p className="whitespace-pre-wrap">{message.body}</p>
                    </div>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      )}
      <div className="panel-body border-t border-border">{children}</div>
    </section>
  )
}
