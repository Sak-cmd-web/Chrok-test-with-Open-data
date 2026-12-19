import { PASSWORD_RULES, strengthOf } from '../validation';

/** Strength meter and the five-rule checklist for a password. */
export function PasswordStrength({ value }: { value: string }) {
  const level = strengthOf(value);
  return (
    <>
      <div className="strength" data-level={level}>
        <div>
          <span />
          <span />
          <span />
        </div>
        <b>{level || 'Not set'}</b>
      </div>
      <ul className="requirements">
        {PASSWORD_RULES.map((rule) => (
          <li key={rule.id} className={rule.test(value) ? 'met' : undefined}>
            {rule.label}
          </li>
        ))}
      </ul>
    </>
  );
}
