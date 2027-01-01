import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

export type Args = Record<string, unknown>;

export function pick(args: Args, keys: Iterable<string>): Args {
  return Object.fromEntries([...keys].filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
}

export function requireString(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || !v) throw new BadRequestException(`${key} is required`);
  return v;
}

export function optionalString(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new BadRequestException(`${key} must be a string`);
  return v;
}

export function optionalBoolean(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new BadRequestException(`${key} must be true or false`);
  return v;
}

/** A calendar day, YYYY-MM-DD. */
export function optionalDate(args: Args, key: string): string | undefined {
  const v = optionalString(args, key);
  if (v !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException(`${key} must be YYYY-MM-DD`);
  return v;
}

/** A moment: YYYY-MM-DD (midnight UTC) or a full ISO time. Returned as an ISO string, so it compares with stored times. */
export function optionalSince(args: Args, key: string): string | undefined {
  const v = optionalString(args, key);
  if (v === undefined) return undefined;
  const at = /^\d{4}-\d{2}-\d{2}(T.+)?$/.test(v) ? new Date(v) : new Date(NaN);
  if (Number.isNaN(at.getTime())) throw new BadRequestException(`${key} must be YYYY-MM-DD or an ISO time`);
  return at.toISOString();
}

export function optionalEnum<T extends string>(args: Args, key: string, allowed: readonly T[]): T | undefined {
  const v = optionalString(args, key);
  if (v !== undefined && !(allowed as readonly string[]).includes(v)) throw new BadRequestException(`${key} must be one of ${allowed.join(', ')}`);
  return v as T | undefined;
}

export function optionalEnums<T extends string>(args: Args, key: string, allowed: readonly T[]): T[] | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => !(allowed as readonly unknown[]).includes(x))) {
    throw new BadRequestException(`${key} must be chosen from ${allowed.join(', ')}`);
  }
  return v as T[];
}

/** A whole number used as a filter. Refused when it isn't one: ignoring a filter would return the wrong list. */
export function optionalCount(args: Args, key: string): number | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new BadRequestException(`${key} must be a whole number, 0 or more`);
  return v;
}

/** A number kept within bounds. Junk falls back: it only changes how much comes back per call. */
export function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return value === undefined || !Number.isFinite(n) ? fallback : Math.min(Math.max(Math.trunc(n), min), max);
}

export interface Window {
  limit: number;
  offset: number;
}

/** `limit` and `offset`, as the paged lists read them. A limit of 0 means the default, not an empty page. */
export function pageArgs(args: Args, fallback: number, max: number): Window {
  return { limit: clamp(args.limit || undefined, fallback, 1, max), offset: clamp(args.offset, 0, 0, Number.MAX_SAFE_INTEGER) };
}

/** One page of a list, and where the next one starts (null when this is the last). */
export function pageOf<T>(all: readonly T[], { limit, offset }: Window) {
  const items = all.slice(offset, offset + limit);
  const reached = offset + items.length;
  return { total: all.length, offset, nextOffset: items.length && reached < all.length ? reached : null, items };
}

/** Validates tool arguments with the same DTO the CMS uses, so the integrity rules can't be bypassed. */
export async function dto<T extends object>(cls: new () => T, plain: Args): Promise<T> {
  const clean = Object.fromEntries(Object.entries(plain).filter(([, v]) => v !== undefined));
  const instance = plainToInstance(cls, clean);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  if (errors.length) {
    const flat = (e: (typeof errors)[number], path = ''): string[] => [
      ...Object.values(e.constraints ?? {}).map((m) => `${path}${m}`),
      ...(e.children ?? []).flatMap((c) => flat(c, `${path}${e.property}.`)),
    ];
    throw new BadRequestException(errors.flatMap((e) => flat(e)).join('; '));
  }
  return instance;
}
