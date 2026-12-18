import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAILTO_MAX, mailtoHref, renderTemplate } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useAuthed } from '@/app/session';
import { Button, Dialog, Input, Select, Textarea, useToast } from '@/components/ui';

export interface EmailContext {
  subject: { type: 'lead' | 'deal'; id: string };
  to?: string;
  contactName: string;
  company?: string;
  dealTitle?: string;
  dealAmount?: string;
}

/**
 * "Email" button + composer. Templates fill in the contact's details; the message opens in the
 * user's own email app (LeadPulse doesn't send email itself yet) and is logged as a note.
 */
export function EmailButton({ ctx, disabled }: { ctx: EmailContext; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="mail" disabled={disabled} title={disabled ? 'Add an email address first' : undefined} onClick={() => setOpen(true)}>
        Email
      </Button>
      {open && <EmailComposer ctx={ctx} onClose={() => setOpen(false)} />}
    </>
  );
}

function EmailComposer({ ctx, onClose }: { ctx: EmailContext; onClose: () => void }) {
  const { session } = useAuthed();
  const toast = useToast();
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api.listTemplates() });
  const [templateId, setTemplateId] = useState('');
  const [to, setTo] = useState(ctx.to ?? '');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [logIt, setLogIt] = useState(true);

  const vars: Record<string, string | undefined> = {
    'contact.firstName': ctx.contactName.split(' ')[0],
    'contact.name': ctx.contactName,
    'contact.company': ctx.company,
    'contact.email': ctx.to,
    'deal.title': ctx.dealTitle,
    'deal.amount': ctx.dealAmount,
    'me.firstName': session.user.name.split(' ')[0],
    'me.name': session.user.name,
    'workspace.name': session.workspace.name,
  };

  useEffect(() => {
    const t = templates.data?.find((x) => x.id === templateId);
    if (!t) return;
    setSubject(renderTemplate(t.subject, vars));
    setBody(renderTemplate(t.body, vars));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId, templates.data]);

  const log = useMutation({
    mutationFn: () => api.logEmail(ctx.subject.type, ctx.subject.id, { to, subject }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notes', ctx.subject.type, ctx.subject.id] });
      qc.invalidateQueries({ queryKey: [ctx.subject.type, ctx.subject.id] });
      qc.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const href = mailtoHref(to, subject, body);
  const tooLong = href.length > MAILTO_MAX;
  const leftover = /\{\{[^}]+\}\}/.test(subject + body);
  const ready = to.trim() && subject.trim() && body.trim();

  const finish = (how: 'open' | 'copy') => {
    if (logIt) log.mutate();
    toast(how === 'open' ? (logIt ? 'Opened in your email app · logged as a note' : 'Opened in your email app') : logIt ? 'Copied · logged as a note' : 'Copied to clipboard');
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Write an email"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!ready}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
                finish('copy');
              } catch {
                toast('Could not copy. Select the text and copy it yourself.', 'error');
              }
            }}
          >
            Copy text
          </Button>
          <a
            className={`btn btn-primary ${!ready || tooLong ? 'disabled' : ''}`}
            href={ready && !tooLong ? href : undefined}
            aria-disabled={!ready || tooLong}
            onClick={(e) => {
              if (!ready || tooLong) return e.preventDefault();
              finish('open');
            }}
          >
            Open in email app
          </a>
        </>
      }
    >
      <Select label="Template" value={templateId} onChange={(e) => setTemplateId(e.target.value)} hint={templates.data && !templates.data.length ? 'No templates yet.' : undefined}>
        <option value="">Start from blank</option>
        {templates.data?.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </Select>
      <Input label="To" type="email" value={to} onChange={(e) => setTo(e.target.value)} />
      <Input label="Subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
      <Textarea label="Message" value={body} rows={9} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
      {leftover && <div className="alert alert-warning">Some placeholders like {'{{…}}'} weren't recognised. Edit them before sending.</div>}
      {tooLong && <div className="alert alert-warning">This message is too long to open in an email app. Use “Copy text” and paste it instead.</div>}
      <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={logIt} onChange={(e) => setLogIt(e.target.checked)} />
        Log this email as a note on the {ctx.subject.type}
      </label>
      <p className="xs muted" style={{ margin: 0 }}>
        The email is sent from your own email app, not from LeadPulse. <Link to="/app/settings/templates">Manage templates</Link>
      </p>
    </Dialog>
  );
}
