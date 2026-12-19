import { useState } from 'react';
import { authService } from '../../../services/authService';
import { Field, PasswordField, PhoneField } from '../components/Field';
import { Segment } from '../components/Segment';
import { StatusBanner, type Status } from '../components/StatusBanner';
import { GoogleButton, PrimaryButton, ScreenHead, ScreenSection } from '../components/ScreenSection';
import { useDelayedSubmit, useForm } from '../useForm';
import { emailOK, MESSAGES, phoneOK } from '../validation';

type Method = 'email' | 'phone';
const METHODS: { value: Method; label: string }[] = [
  { value: 'email', label: 'Email Address' },
  { value: 'phone', label: 'Phone Number' },
];

interface LoginScreenProps {
  active: boolean;
  onGoogle: () => void;
}

export function LoginScreen({ active, onGoogle }: LoginScreenProps) {
  const [method, setMethod] = useState<Method>('email');
  const [status, setStatus] = useState<Status | null>(null);
  const { loading, run } = useDelayedSubmit();
  const form = useForm({ email: '', phone: '', password: '' }, (values) => ({
    ...(method === 'email'
      ? { email: { error: emailOK(values.email) ? '' : MESSAGES.email } }
      : { phone: { error: phoneOK(values.phone) ? '' : MESSAGES.phone } }),
    password: { error: values.password ? '' : MESSAGES.password },
  }));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = form.validate();
    if (invalid) {
      document.getElementById(`login${invalid[0].toUpperCase()}${invalid.slice(1)}`)?.focus();
      return;
    }
    /* The password is cleared from the form immediately and never kept. */
    const credentials = {
      method,
      identifier: method === 'email' ? form.values.email : form.values.phone,
      secret: form.values.password,
    };
    form.clear('password');
    run(async () => {
      const result = await authService.signIn(credentials);
      if (result.ok && result.session) {
        setStatus({ kind: 'success', content: <><strong>Demo sign-in complete.</strong><br />Opening Chrok…</> });
        const { session } = result;
        setTimeout(() => authService.startSession(session), 450);
      } else {
        setStatus({ kind: 'error', content: <><strong>Sign-in failed.</strong><br />Check your details and try again.</> });
      }
    });
  };

  return (
    <ScreenSection name="login" titleId="loginTitle" active={active}>
      <ScreenHead titleId="loginTitle" kicker="DEMO ACCESS · CHROK ID" title="Welcome Back">
        <p>Sign in to continue your journey with Chrok.</p>
        <p className="demo-note">Demo sign-in: the form is checked, but no account is verified.</p>
      </ScreenHead>
      <form id="loginForm" noValidate onSubmit={submit}>
        <Segment value={method} label="Sign in method" options={METHODS} onChange={setMethod} />
        {method === 'email' ? (
          <Field
            id="loginEmail"
            name="email"
            label="Email address"
            icon="＠"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={form.values.email}
            message={form.messages.email}
            onChange={(value) => form.set('email', value)}
          />
        ) : (
          <PhoneField
            codeId="loginCode"
            id="loginPhone"
            name="phone"
            label="Phone number"
            autoComplete="tel-national"
            placeholder="12 345 678"
            value={form.values.phone}
            message={form.messages.phone}
            onChange={(value) => form.set('phone', value)}
          />
        )}
        <PasswordField
          id="loginPassword"
          name="password"
          label="Password"
          icon="✦"
          autoComplete="current-password"
          placeholder="Enter your password"
          value={form.values.password}
          message={form.messages.password}
          onChange={(value) => form.set('password', value)}
        />
        <div className="form-row">
          <label className="check">
            <input type="checkbox" name="remember" />
            <span />
            Remember me
          </label>
          <a href="#forgot">Forgot password?</a>
        </div>
        <StatusBanner id="loginStatus" status={status} />
        <PrimaryButton label="Sign In" loading={loading} />
        <div className="divider">
          <span>or continue securely with</span>
        </div>
        <GoogleButton onClick={onGoogle} />
        <p className="switch-copy">
          Don’t have an account? <a href="#register">Create Account</a>
        </p>
      </form>
    </ScreenSection>
  );
}
