import * as Result from './result.ts';

/** A value that carries its own name, so code can tell at runtime which case it holds. */
export interface Tagged<Name extends string = string> {
  /** The name of the case. */
  readonly type: Name;
}

/** One handler for each case of the union `U`. */
export type Handlers<U extends Tagged, B> = {
  readonly [Name in U['type']]: (value: Extract<U, Tagged<Name>>) => B;
};

/** Runs the handler for the case `value` holds. Leaving out a case is a type error. */
export const matchTag = <U extends Tagged, B>(value: U, handlers: Handlers<U, B>): B =>
  handlers[value.type as U['type']](value as never);

declare const named: unique symbol;

/**
 * A `T` that has been given a name. `Nom<'Celsius', number>` is a number at runtime, but the
 * compiler will not let another number, or another name, stand in for it.
 */
export type Nom<Name extends string, T> = T & { readonly [named]: Name };

/** The one door to a {@link Nom}: a check, and a constructor that runs it. */
export interface Nominator<Name extends string, T> {
  /** The name it gives. */
  readonly name: Name;
  /** Whether a value passes the check. */
  readonly is: (value: T) => value is Nom<Name, T>;
  /** The named value, or a failure that says which name was refused. */
  readonly make: (value: T) => Result.Result<NotNamed<Name, T>, Nom<Name, T>>;
}

/** Why a value was refused a name. */
export interface NotNamed<Name extends string, T> extends Tagged<'not-named'> {
  /** The name that was refused. */
  readonly name: Name;
  /** The value that did not pass. */
  readonly value: T;
}

/**
 * Makes a name for the values of `T` that pass `check`. Give `T` through the check's parameter:
 * `nominator('Even', (n: number) => n % 2 === 0)`.
 */
export const nominator = <const Name extends string, T>(
  name: Name,
  check: (value: T) => boolean,
): Nominator<Name, T> => {
  const is = (value: T): value is Nom<Name, T> => check(value);
  return {
    name,
    is,
    make: (value) =>
      is(value) ? Result.pass(value) : Result.fail({ type: 'not-named', name, value }),
  };
};
