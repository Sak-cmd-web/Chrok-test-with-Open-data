import { useState } from 'react';
import { authService } from '../../../services/authService';
import { PasswordField } from '../components/Field';
import { PasswordStrength } from '../components/PasswordStrength';
import { StatusBanner, type Status } from '../components/StatusBanner';
import { PrimaryButton, ScreenHead, ScreenSection } from '../components/ScreenSection';
import { useDelayedSubmit, useForm } from '../useForm';
import { confirmCheck, MESSAGES, passwordOK } from '../validation';

export function ResetScreen({ active }: { active: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const { loading, run } = useDelayedSubmit();
  const form = useForm(
    { password: '', confirm: '' },
    (values) => ({
      password: { error: passwordOK(values.password) ? '' : MESSAGES.strongPassword },
      confirm: confirmCheck(values.confirm, values.password),
    }),
    ['confirm'],
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = form.validate();
    if (invalid) {
      document.getElementById(invalid === 'password' ? 'resetPassword' : 'resetConfirm')?.focus();
      return;
    }
    run(async () => {
      await authService.resetPassword({ secret: form.values.password });
      setStatus({
        kind: 'success',
        content: <strong>Password updated! Returning to Sign In…</strong>,
      });
      window.setTimeout(() => {
        setStatus(null);
        window.location.hash = '#login';
      }, 1100);
    });
  };

  return (
    <ScreenSection name="reset" titleId="resetTitle" active={active}>
      <ScreenHead titleId="resetTitle" kicker="PASSWORD RECOVERY" title="Set a New Password" icon="✦">
        <p>Create a secure password you haven’t used before.</p>
      </ScreenHead>
      <form id="resetForm" noValidate onSubmit={submit}>
        <PasswordField id="resetPassword" label="New password" autoComplete="new-password" placeholder="Create a strong password" value={form.values.password} message={form.messages.password} onChange={(v) => form.set('password', v)} />
        <PasswordStrength value={form.values.password} />
        <PasswordField id="resetConfirm" label="Confirm new password" autoComplete="new-password" placeholder="Repeat your password" value={form.values.confirm} message={form.messages.confirm} onChange={(v) => form.set('confirm', v)} />
        <StatusBanner id="resetStatus" status={status} />
        <PrimaryButton label="Reset Password" loading={loading} />
        <p className="switch-copy">
          <a href="#login">← Return to Sign In</a>
        </p>
      </form>
    </ScreenSection>
  );
}
