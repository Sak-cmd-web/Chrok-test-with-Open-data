import { useEffect, useRef, useState } from 'react';
import { OtpInput } from '../components/OtpInput';
import { StatusBanner, type Status } from '../components/StatusBanner';
import { PrimaryButton, ScreenHead, ScreenSection } from '../components/ScreenSection';

const RESEND_SECONDS = 30;

interface VerifyScreenProps {
  channel: 'email' | 'phone';
  active: boolean;
  /** Masked destination shown in the intro, such as yo•••@example.com. */
  masked: string;
  recoveryFlow: boolean;
  onResend: () => void;
}

const COPY = {
  email: {
    name: 'verify-email' as const,
    titleId: 'verifyEmailTitle',
    icon: '✉',
    kicker: 'EMAIL VERIFICATION',
    title: 'Check Your Inbox',
    lead: 'Enter the six-digit code sent to',
    note: 'Enter any 6-digit verification code to continue.',
    group: 'Six-digit email verification code',
    submit: 'Verify Email',
    other: 'Use another email',
  },
  phone: {
    name: 'verify-phone' as const,
    titleId: 'verifyPhoneTitle',
    icon: '⌁',
    kicker: 'PHONE VERIFICATION',
    title: 'Enter Your OTP',
    lead: 'Enter the six-digit SMS code sent to',
    note: 'Enter any 6-digit SMS code to continue.',
    group: 'Six-digit phone verification code',
    submit: 'Verify Phone',
    other: 'Use another phone number',
  },
};

/** Six-digit code entry with a 30-second resend timer. No code is ever checked. */
export function VerifyScreen({ channel, active, masked, recoveryFlow, onResend }: VerifyScreenProps) {
  const copy = COPY[channel];
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [seconds, setSeconds] = useState(RESEND_SECONDS);
  const [counting, setCounting] = useState(false);
  const firstInput = useRef<HTMLDivElement>(null);
  const wasActive = useRef(false);

  /* Entering a verification screen starts a fresh countdown. Reaching zero
     leaves Resend enabled until the user presses it or starts a new visit. */
  useEffect(() => {
    if (active && !wasActive.current) {
      setSeconds(RESEND_SECONDS);
      setCounting(true);
    } else if (!active && wasActive.current) {
      setCounting(false);
    }
    wasActive.current = active;
  }, [active]);

  useEffect(() => {
    if (!counting) return undefined;
    const timer = setInterval(() => {
      setSeconds((value) => {
        if (value <= 1) {
          clearInterval(timer);
          setCounting(false);
          return 0;
        }
        return value - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [counting]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (digits.join('').length !== 6) {
      setMessage('Please enter all six digits.');
      firstInput.current?.querySelector('input')?.focus();
      return;
    }
    setMessage('');
    setStatus({
      kind: 'success',
      content: <strong>Code verified! {recoveryFlow ? 'Opening password reset…' : 'Returning to Sign In…'}</strong>,
    });
    window.setTimeout(() => {
      setStatus(null);
      setDigits(Array(6).fill(''));
      window.location.hash = recoveryFlow ? '#reset' : '#login';
    }, 500);
  };

  const resend = () => {
    onResend();
    setSeconds(RESEND_SECONDS);
    setCounting(true);
  };

  return (
    <ScreenSection name={copy.name} titleId={copy.titleId} active={active}>
      <ScreenHead titleId={copy.titleId} kicker={copy.kicker} title={copy.title} icon={copy.icon} iconClass="mail" className="centered">
        <p>
          {copy.lead} <strong>{masked}</strong>.
        </p>
      </ScreenHead>
      <form className="verify-form" noValidate onSubmit={submit}>
        <div className="prototype-note">
          <i>i</i>
          <span>{copy.note}</span>
        </div>
        <div ref={firstInput}>
          <OtpInput label={copy.group} digits={digits} onChange={setDigits} />
        </div>
        <span className="field-message standalone otp-message">{message}</span>
        <div className="resend">
          Didn’t receive it?{' '}
          <button type="button" disabled={seconds > 0} onClick={resend}>
            {seconds > 0 ? (
              <>
                Resend in <span>{seconds}</span>s
              </>
            ) : (
              'Resend code'
            )}
          </button>
        </div>
        <StatusBanner className="verify-status" status={status} />
        <PrimaryButton label={copy.submit} />
        <p className="switch-copy">
          <a href="#forgot">{copy.other}</a>
        </p>
      </form>
    </ScreenSection>
  );
}
