import { useState } from 'react';
import { authService } from '../../../services/authService';
import { Field, PhoneField } from '../components/Field';
import { Segment } from '../components/Segment';
import { StatusBanner, type Status } from '../components/StatusBanner';
import { PrimaryButton, ScreenHead, ScreenSection } from '../components/ScreenSection';
import { useDelayedSubmit, useForm } from '../useForm';
import { emailOK, MESSAGES, phoneOK } from '../validation';

type Method = 'email' | 'phone';
const METHODS: { value: Method; label: string }[] = [
  { value: 'email', label: 'Email Address' },
  { value: 'phone', label: 'Phone Number' },
];

interface ForgotScreenProps {
  active: boolean;
  /** Called with the typed email and phone so the verify screens can show masked copies. */
  onRequested: (target: { email: string; phone: string }) => void;
}

export function ForgotScreen({ active, onRequested }: ForgotScreenProps) {
  const [method, setMethod] = useState<Method>('email');
  const [status, setStatus] = useState<Status | null>(null);
  const { loading, run } = useDelayedSubmit();
  const form = useForm({ email: '', phone: '' }, (values) =>
    method === 'email'
      ? { email: { error: emailOK(values.email) ? '' : MESSAGES.email } }
      : { phone: { error: phoneOK(values.phone) ? '' : MESSAGES.phone } },
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = form.validate();
    if (invalid) {
      document.getElementById(invalid === 'email' ? 'recoveryEmail' : 'recoveryPhone')?.focus();
      return;
    }
    onRequested({ email: form.values.email, phone: form.values.phone });
    const target = method === 'email' ? form.values.email : form.values.phone;
    run(async () => {
      await authService.requestRecovery({ method, target });
      setStatus({
        kind: 'success',
        content: <strong>Verification code sent! Opening code entry…</strong>,
      });
      window.setTimeout(() => {
        setStatus(null);
        window.location.hash = `#verify-${method}`;
      }, 450);
    });
  };

  return (
    <ScreenSection name="forgot" titleId="forgotTitle" active={active}>
      <ScreenHead titleId="forgotTitle" kicker="ACCOUNT RECOVERY" title="Forgot Your Password?" icon="↗">
        <p>No worries. We’ll help you recover your account.</p>
      </ScreenHead>
      <form id="forgotForm" noValidate onSubmit={submit}>
        <Segment value={method} label="Recovery method" options={METHODS} onChange={setMethod} />
        {method === 'email' ? (
          <Field id="recoveryEmail" name="email" label="Registered email" type="email" autoComplete="email" placeholder="you@example.com" value={form.values.email} message={form.messages.email} onChange={(v) => form.set('email', v)} />
        ) : (
          <PhoneField codeId="recoveryCode" id="recoveryPhone" name="phone" label="Registered phone" placeholder="12 345 678" value={form.values.phone} message={form.messages.phone} onChange={(v) => form.set('phone', v)} />
        )}
        <StatusBanner id="forgotStatus" status={status} />
        <PrimaryButton label="Send Verification Code" loading={loading} />
        <p className="switch-copy">
          <a href="#login">← Return to Sign In</a>
        </p>
      </form>
    </ScreenSection>
  );
}
