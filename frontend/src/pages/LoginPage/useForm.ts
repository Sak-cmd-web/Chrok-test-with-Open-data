import { useRef, useState } from 'react';
import type { Check } from './validation';

export interface FieldMessage {
  error: string;
  hint: string;
  /** True once the field has been validated at least once. */
  checked: boolean;
}

type Rules<K extends string> = (values: Record<K, string>) => Partial<Record<K, Check>>;

/**
 * Controlled values plus per-field validation messages. `rules` returns a
 * check for every field that currently applies. Fields re-check live while
 * typing once they show an error, and `liveFields` (confirm-password) always do.
 */
export function useForm<K extends string>(initial: Record<K, string>, rules: Rules<K>, liveFields: NoInfer<K>[] = []) {
  const [values, setValues] = useState(initial);
  const [messages, setMessages] = useState<Partial<Record<K, FieldMessage>>>({});
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  const toMessage = (check: Check): FieldMessage => ({ error: check.error, hint: check.hint ?? '', checked: true });

  const set = (name: K, value: string) => {
    const next = { ...values, [name]: value };
    setValues(next);
    if (messages[name]?.error || liveFields.includes(name)) {
      const check = rulesRef.current(next)[name];
      if (check) setMessages((current) => ({ ...current, [name]: toMessage(check) }));
    }
  };

  /** Validates every applicable field and returns the first invalid one, if any. */
  const validate = (): K | null => {
    const checks = rulesRef.current(values);
    const next: Partial<Record<K, FieldMessage>> = {};
    let firstInvalid: K | null = null;
    (Object.keys(checks) as K[]).forEach((name) => {
      const check = checks[name] as Check;
      next[name] = toMessage(check);
      if (check.error && !firstInvalid) firstInvalid = name;
    });
    setMessages((current) => ({ ...current, ...next }));
    return firstInvalid;
  };

  const clear = (name: K) => setValues((current) => ({ ...current, [name]: '' }));

  return { values, messages, set, validate, clear };
}

/** Shows a button spinner briefly, then runs the action (the prototype's request delay). */
export function useDelayedSubmit(delayMs = 650) {
  const [loading, setLoading] = useState(false);
  const run = (action: () => Promise<void> | void) => {
    setLoading(true);
    setTimeout(async () => {
      setLoading(false);
      await action();
    }, delayMs);
  };
  return { loading, run };
}
