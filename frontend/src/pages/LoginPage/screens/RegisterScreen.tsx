import { useState } from 'react';
import { authService } from '../../../services/authService';
import { Field, PasswordField, PhoneField } from '../components/Field';
import { PasswordStrength } from '../components/PasswordStrength';
import { StatusBanner, type Status } from '../components/StatusBanner';
import { GoogleButton, PrimaryButton, ScreenHead, ScreenSection } from '../components/ScreenSection';
import { useDelayedSubmit, useForm } from '../useForm';
import { confirmCheck, emailOK, MESSAGES, passwordOK, phoneOK } from '../validation';

const FIELD_IDS = {
  fullName: 'fullName',
  username: 'username',
  email: 'registerEmail',
  phone: 'registerPhone',
  password: 'registerPassword',
  confirm: 'confirmPassword',
} as const;

interface RegisterScreenProps {
  active: boolean;
  onGoogle: () => void;
  onLegal: (document: string) => void;
}

export function RegisterScreen({ active, onGoogle, onLegal }: RegisterScreenProps) {
  const [terms, setTerms] = useState(false);
  const [termsMessage, setTermsMessage] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const { loading, run } = useDelayedSubmit();
  const form = useForm(
    { fullName: '', username: '', email: '', phone: '', password: '', confirm: '' },
    (values) => ({
      fullName: { error: values.fullName.trim().length >= 2 ? '' : 'Enter your full name.' },
      username: { error: /^[A-Za-z0-9_]{3,24}$/.test(values.username) ? '' : 'Use 3–24 letters, numbers, or underscores.' },
      email: { error: emailOK(values.email) ? '' : MESSAGES.email },
      phone: { error: phoneOK(values.phone) ? '' : MESSAGES.phone },
      password: { error: passwordOK(values.password) ? '' : MESSAGES.strongPassword },
      confirm: confirmCheck(values.confirm, values.password),
    }),
    ['confirm'],
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = form.validate();
    setTermsMessage(terms ? '' : 'Accept the Terms and Privacy Policy to continue.');
    if (invalid || !terms) {
      if (invalid) document.getElementById(FIELD_IDS[invalid])?.focus();
      else document.getElementById('terms')?.focus();
      return;
    }
    run(async () => {
      const result = await authService.register({ email: form.values.email, phone: form.values.phone });
      setStatus(
        result.ok
          ? { kind: 'success', content: <strong>Account created.</strong> }
          : {
              kind: 'error',
              content: (
                <>
                  <strong>Account creation requires a backend.</strong>
                  <br />
                  No account was created. You can preview the next interface safely.
                  <div className="status-actions">
                    <a href="#verify-email">Preview email verification</a>
                    <a href="#verify-phone">Preview phone verification</a>
                  </div>
                </>
              ),
            },
      );
    });
  };

  return (
    <ScreenSection name="register" titleId="registerTitle" active={active}>
      <ScreenHead titleId="registerTitle" kicker="NEW CHROK ID" title="Create Your Account" className="compact">
        <p>Join Chrok for smarter, safer urban mobility.</p>
      </ScreenHead>
      <form id="registerForm" noValidate onSubmit={submit}>
        <div className="field-grid">
          <Field id="fullName" name="fullName" label="Full name" autoComplete="name" placeholder="Sokha Chan" value={form.values.fullName} message={form.messages.fullName} onChange={(v) => form.set('fullName', v)} />
          <Field id="username" name="username" label="Username" autoComplete="username" placeholder="sokha_c" value={form.values.username} message={form.messages.username} onChange={(v) => form.set('username', v)} />
        </div>
        <Field id="registerEmail" name="email" label="Gmail / Email address" type="email" autoComplete="email" placeholder="you@example.com" value={form.values.email} message={form.messages.email} onChange={(v) => form.set('email', v)} />
        <PhoneField codeId="registerCode" id="registerPhone" name="phone" label="Phone number" autoComplete="tel-national" placeholder="12 345 678" value={form.values.phone} message={form.messages.phone} onChange={(v) => form.set('phone', v)} />
        <PasswordField id="registerPassword" name="password" label="Password" autoComplete="new-password" placeholder="Create a strong password" value={form.values.password} message={form.messages.password} onChange={(v) => form.set('password', v)} />
        <PasswordStrength value={form.values.password} />
        <PasswordField id="confirmPassword" name="confirm" label="Confirm password" autoComplete="new-password" placeholder="Repeat your password" value={form.values.confirm} message={form.messages.confirm} onChange={(v) => form.set('confirm', v)} />
        <label className="check terms">
          <input id="terms" type="checkbox" checked={terms} onChange={(event) => setTerms(event.target.checked)} />
          <span />
          <span>
            I agree to the{' '}
            <button type="button" className="inline-link" onClick={() => onLegal('Terms and Conditions')}>
              Terms and Conditions
            </button>{' '}
            and{' '}
            <button type="button" className="inline-link" onClick={() => onLegal('Privacy Policy')}>
              Privacy Policy
            </button>
            .
          </span>
        </label>
        <span className="field-message standalone" id="termsMsg">
          {termsMessage}
        </span>
        <StatusBanner id="registerStatus" status={status} />
        <PrimaryButton label="Create Account" loading={loading} />
        <GoogleButton onClick={onGoogle} />
        <p className="switch-copy">
          Already have an account? <a href="#login">Sign In</a>
        </p>
      </form>
    </ScreenSection>
  );
}
