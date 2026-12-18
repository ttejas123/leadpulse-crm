import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { publicSubmissionSchema, zodFieldErrors } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { Button, Input, Skeleton, Textarea } from '@/components/ui';
import { LogoMark } from '@/components/Icon';

/**
 * Public enquiry form (no sign-in). Also works inside an <iframe> on the customer's own website.
 * The hidden "website" field is a honeypot: people never see it; bots fill it in.
 */
export function PublicForm() {
  const { key = '' } = useParams();
  const form = useQuery({ queryKey: ['public-form', key], queryFn: () => api.getPublicForm(key), retry: false });
  const [values, setValues] = useState({ name: '', email: '', phone: '', company: '', message: '', website: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState('');

  useEffect(() => {
    document.title = form.data?.title ?? 'Contact form';
  }, [form.data]);

  const set = (k: keyof typeof values) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = publicSubmissionSchema.safeParse(values);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setFailure('');
    setSending(true);
    try {
      await api.submitPublicForm(key, parsed.data);
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      else setFailure(err instanceof ApiError && err.status === 429 ? 'Too many messages from your connection. Please try again in a few minutes.' : errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="public-form-page">
      <div className="public-form card">
        {form.isLoading ? (
          <div className="stack">
            <Skeleton height={28} width="60%" />
            <Skeleton height={200} />
          </div>
        ) : form.isError ? (
          <div className="stack" style={{ textAlign: 'center' }}>
            <h1 className="display" style={{ fontSize: 24, margin: 0 }}>
              This form is not available
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              The link may be out of date. Please contact the business another way.
            </p>
          </div>
        ) : done ? (
          <div className="stack" style={{ textAlign: 'center' }} role="status">
            <h1 className="display" style={{ fontSize: 24, margin: 0 }}>
              Message sent
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              {form.data!.thankYou}
            </p>
          </div>
        ) : (
          <form className="stack" onSubmit={submit} noValidate>
            <div>
              <h1 className="display" style={{ fontSize: 26, margin: 0 }}>
                {form.data!.title}
              </h1>
              {form.data!.intro && (
                <p className="muted" style={{ margin: '8px 0 0' }}>
                  {form.data!.intro}
                </p>
              )}
            </div>
            {failure && (
              <div className="alert alert-danger" role="alert">
                {failure}
              </div>
            )}
            <Input label="Your name" required autoComplete="name" maxLength={200} value={values.name} onChange={set('name')} error={errors.name} />
            <Input label="Email" required type="email" autoComplete="email" maxLength={254} value={values.email} onChange={set('email')} error={errors.email} />
            <div className="grid-2" style={{ gap: 16 }}>
              <Input label="Phone" type="tel" autoComplete="tel" maxLength={40} value={values.phone} onChange={set('phone')} error={errors.phone} />
              <Input label="Company" autoComplete="organization" maxLength={200} value={values.company} onChange={set('company')} error={errors.company} />
            </div>
            <Textarea label="How can we help?" rows={4} maxLength={2000} value={values.message} onChange={set('message')} error={errors.message} />
            <div className="hp" aria-hidden="true">
              <label>
                Leave this empty
                <input tabIndex={-1} autoComplete="off" value={values.website} onChange={set('website')} />
              </label>
            </div>
            <Button type="submit" variant="primary" size="lg" loading={sending}>
              Send message
            </Button>
            <p className="xs muted" style={{ margin: 0 }}>
              Your details are only used to reply to your enquiry.
            </p>
          </form>
        )}
      </div>
      <p className="public-form-foot xs muted">
        <LogoMark size={12} /> Powered by LeadPulse
      </p>
    </main>
  );
}
