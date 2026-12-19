import { useState, type HTMLInputTypeAttribute, type InputHTMLAttributes, type ReactNode } from 'react';
import type { FieldMessage } from '../useForm';

interface FieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  message?: FieldMessage;
  type?: HTMLInputTypeAttribute;
  icon?: string;
  autoComplete?: string;
  placeholder?: string;
  inputMode?: InputHTMLAttributes<HTMLInputElement>['inputMode'];
  name?: string;
  children?: ReactNode;
  className?: string;
}

/** A labelled input with its validation message, matching the prototype markup. */
export function Field({ id, label, value, onChange, message, type = 'text', icon, className = '', children, ...input }: FieldProps) {
  const invalid = Boolean(message?.error);
  const valid = Boolean(message?.checked) && !invalid && Boolean(value);
  const classes = `field${className ? ` ${className}` : ''}${invalid ? ' invalid' : ''}${valid ? ' valid' : ''}`;
  return (
    <div className={classes}>
      <label htmlFor={id}>{label}</label>
      {icon && (
        <span className="field-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <input
        id={id}
        type={type}
        value={value}
        aria-invalid={invalid}
        aria-describedby={`${id}Msg`}
        onChange={(event) => onChange(event.target.value)}
        {...input}
      />
      {children}
      <span className="field-message" id={`${id}Msg`}>
        {message?.error || message?.hint}
      </span>
    </div>
  );
}

/** Password input with the show/hide toggle matching the login page SVG eye icon. */
export function PasswordField(props: Omit<FieldProps, 'type' | 'children' | 'className'>) {
  const [shown, setShown] = useState(false);
  return (
    <Field {...props} type={shown ? 'text' : 'password'} className="password-field">
      <button
        className={`visibility${shown ? ' on' : ''}`}
        type="button"
        aria-label={shown ? 'Hide password' : 'Show password'}
        onClick={() => setShown((value) => !value)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {shown ? (
            <path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.9M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 4.3-1" />
          ) : (
            <>
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
              <circle cx="12" cy="12" r="3" />
            </>
          )}
        </svg>
      </button>
    </Field>
  );
}

/** Country-code select paired with a phone input. */
export function PhoneField({
  codeId,
  hidden,
  ...field
}: Omit<FieldProps, 'type' | 'children' | 'className'> & { codeId: string; hidden?: boolean }) {
  return (
    <div className="phone-wrap" hidden={hidden}>
      <div className="field code-field">
        <label htmlFor={codeId}>Code</label>
        <select id={codeId} aria-label="Country code">
          <option>+855</option>
        </select>
      </div>
      <Field {...field} type="tel" inputMode="tel" />
    </div>
  );
}
