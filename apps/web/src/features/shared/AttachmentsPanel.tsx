import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ATTACHMENT_TYPES, ATTACHMENTS_PER_RECORD, attachmentProblem } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { relativeTime } from '@/lib/format';
import type { Attachment } from '@/lib/types';
import { useAuthed, useMembers } from '@/app/session';
import { Button, ConfirmDialog, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

const ACCEPT = Object.keys(ATTACHMENT_TYPES)
  .map((e) => `.${e}`)
  .join(',');

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const kindLabel = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? 'file').toUpperCase().slice(0, 4);

/** Files attached to a lead or deal: upload (button or drop), download, delete. */
export function AttachmentsPanel({ subject, canWrite }: { subject: { type: 'lead' | 'deal'; id: string }; canWrite: boolean }) {
  const { session, can } = useAuthed();
  const { byId } = useMembers();
  const toast = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<Attachment | null>(null);
  const key = ['attachments', subject.type, subject.id];

  const list = useQuery({ queryKey: key, queryFn: () => api.listAttachments(subject.type, subject.id) });
  const files = list.data ?? [];
  const full = files.length >= ATTACHMENTS_PER_RECORD;

  const upload = useMutation({
    mutationFn: async (file: File) => {
      // Same checks the server runs, so most problems are reported before any upload starts.
      const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
      const problem = attachmentProblem(file.name, file.size, head);
      if (problem) throw new Error(problem);
      return api.uploadAttachment(subject.type, subject.id, file);
    },
    onSuccess: (a) => {
      toast(`Attached ${a.fileName}`);
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (a: Attachment) => api.deleteAttachment(a.id),
    onSuccess: (_v, a) => {
      toast(`Deleted ${a.fileName}`);
      setConfirm(null);
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => {
      toast(errorMessage(e), 'error');
      setConfirm(null);
    },
  });

  const start = (fileList: FileList | null) => {
    setError('');
    const file = fileList?.[0];
    if (!file) return;
    if (fileList!.length > 1) toast('One file at a time — uploading the first.', 'error');
    upload.mutate(file);
  };

  const download = async (a: Attachment) => {
    try {
      await api.downloadAttachment(a);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const canDelete = (a: Attachment) => canWrite && (a.uploadedBy === session.user.id || can('deals.viewAll'));

  return (
    <section className="card" aria-labelledby={`att-${subject.id}`}>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2 id={`att-${subject.id}`} className="card-title">
          Files {files.length > 0 && <span className="muted">· {files.length}</span>}
        </h2>
        {canWrite && (
          <Button size="sm" icon="upload" loading={upload.isPending} disabled={full} onClick={() => input.current?.click()}>
            Attach file
          </Button>
        )}
      </div>

      {canWrite && (
        <>
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => (start(e.target.files), (e.target.value = ''))} />
          {!full && (
            <div
              className={`file-drop ${over ? 'over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                start(e.dataTransfer.files);
              }}
            >
              {upload.isPending ? 'Uploading…' : 'Drop a file here · PDF, images, Office, text or CSV · up to 10 MB'}
            </div>
          )}
          {full && <p className="xs muted">This record has the maximum of {ATTACHMENTS_PER_RECORD} files. Delete one to add another.</p>}
          {error && (
            <div className="alert alert-danger" role="alert" style={{ marginTop: 8 }}>
              {error}
            </div>
          )}
        </>
      )}

      {list.isLoading ? (
        <p className="small muted">Loading…</p>
      ) : list.isError ? (
        <p className="small" style={{ color: 'var(--danger)' }}>
          {errorMessage(list.error)}
        </p>
      ) : files.length === 0 ? (
        <p className="small muted" style={{ margin: '8px 0 0' }}>
          No files yet{canWrite ? '. Attach proposals, contracts or briefs here.' : '.'}
        </p>
      ) : (
        <ul className="file-list">
          {files.map((a) => (
            <li key={a.id}>
              <span className="file-kind" aria-hidden="true">
                {kindLabel(a.fileName)}
              </span>
              <span className="grow" style={{ minWidth: 0 }}>
                <button type="button" className="file-name" onClick={() => download(a)} title={`Download ${a.fileName}`}>
                  {a.fileName}
                </button>
                <span className="xs muted">
                  {formatBytes(a.sizeBytes)} · {byId(a.uploadedBy)?.name ?? 'Former member'} · {relativeTime(a.createdAt)}
                </span>
              </span>
              <Button size="sm" variant="ghost" icon="download" aria-label={`Download ${a.fileName}`} onClick={() => download(a)} />
              {canDelete(a) && (
                <Button size="sm" variant="ghost" aria-label={`Delete ${a.fileName}`} onClick={() => setConfirm(a)}>
                  <Icon name="close" size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={!!confirm}
        title="Delete this file?"
        body={`${confirm?.fileName ?? ''} will be removed for everyone. This cannot be undone.`}
        confirmLabel="Delete file"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => confirm && remove.mutate(confirm)}
        onClose={() => setConfirm(null)}
      />
    </section>
  );
}
