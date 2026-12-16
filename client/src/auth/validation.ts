// Client-side checks that mirror the server (API_CONTRACT 0), so mistakes show before a request.
import { ApiError } from '../api';
import type { ValidationIssue } from '../types';

export type AuthField = 'email' | 'password' | 'name';
export type FieldErrors = Partial<Record<AuthField, string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELDS: readonly string[] = ['email', 'password', 'name'];

export function validateLogin(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!email.trim()) errors.email = 'Enter your email.';
  if (!password) errors.password = 'Enter your password.';
  return errors;
}

export function validateRegister(email: string, password: string, name: string): FieldErrors {
  const errors: FieldErrors = {};
  const cleanEmail = email.trim();
  if (!cleanEmail) errors.email = 'Enter your email.';
  else if (!EMAIL.test(cleanEmail)) errors.email = 'Enter a valid email address.';
  if (password.length < 8) errors.password = 'Use at least 8 characters.';
  else if (password.length > 72) errors.password = 'Use at most 72 characters.';
  const cleanName = name.trim();
  if (cleanName.length < 1) errors.name = 'Enter your name.';
  else if (cleanName.length > 50) errors.name = 'Use at most 50 characters.';
  return errors;
}

// Server field problems mapped onto the form fields. Unknown fields are dropped.
export function fieldErrorsFrom(issues: ValidationIssue[] | undefined): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of issues ?? []) {
    if (FIELDS.includes(issue.field) && !out[issue.field as AuthField]) out[issue.field as AuthField] = issue.message;
  }
  return out;
}

// The field errors carried by an error from the API, or {} for anything else.
export function fieldErrorsOf(err: unknown): FieldErrors {
  return err instanceof ApiError ? fieldErrorsFrom(err.errors) : {};
}

// Forgot-password form: the email must be present and look like an address.
export function validateForgot(email: string): FieldErrors {
  const clean = email.trim();
  if (!clean) return { email: 'Enter your email.' };
  if (!EMAIL.test(clean)) return { email: 'Enter a valid email address.' };
  return {};
}

export interface NewPasswordErrors {
  password?: string;
  confirm?: string;
}

// Reset-password form: the same password rules as register, plus the two fields must match.
export function validateNewPassword(password: string, confirm: string): NewPasswordErrors {
  const errors: NewPasswordErrors = {};
  if (password.length < 8) errors.password = 'Use at least 8 characters.';
  else if (password.length > 72) errors.password = 'Use at most 72 characters.';
  if (confirm !== password) errors.confirm = 'The passwords do not match.';
  return errors;
}
