/**
 * Whether a JSON value, known to its literals, is one a shape takes, and if not where. TypeScript's own
 * check of a generic argument lets an unknown key by.
 *
 * @module
 */

type Plain = string | number | boolean | bigint | symbol | null | undefined;
type KeysOf<U> = U extends Plain | readonly unknown[] ? never : U extends object ? keyof U : never;
type AtKey<U, K> = U extends Plain | readonly unknown[] ? never : K extends keyof U ? U[K] : never;
type ItemOf<U> = U extends readonly (infer E)[] ? E : never;
/** The keys every one of the shapes needs. */
type Needed<U> = {
  [K in keyof U]-?: Record<never, never> extends Pick<U, K> ? never : K;
}[keyof U];
type Lacking<K, P extends string> = K extends string ? `${P} lacks ${K}` : never;
type Join<P extends string, K extends string> = P extends '' ? K : `${P}.${K}`;

type Inside<T, Shape, P extends string> = T extends Plain
  ? [T] extends [Shape]
    ? never
    : `${P} does not take ${T extends symbol ? 'a symbol' : `${Exclude<T, symbol>}`}`
  : T extends readonly unknown[]
    ? [ItemOf<Shape>] extends [never]
      ? `${P} takes no list`
      : Items<T, ItemOf<Shape>, P>
    : [KeysOf<Shape>] extends [never]
      ? `${P} takes no object`
      : | {
            [K in keyof T & string]: K extends KeysOf<Shape>
              ? Inside<T[K], AtKey<Shape, K>, Join<P, K>>
              : `${Join<P, K>} is not known`;
          }[keyof T & string]
        | Lacking<Exclude<Needed<Exclude<Shape, Plain>>, keyof T>, P>;
type Items<T extends readonly unknown[], Shape, P extends string> = number extends T['length']
  ? Inside<T[number], Shape, `${P}[]`>
  : { [I in keyof T]: Inside<T[I], Shape, `${P}[${I & string}]`> }[number];

/** `never` when `T` fits, else what is wrong with it. */
export type Misfit<T, Shape, P extends string> = [Inside<T, Shape, P>] extends [never]
  ? [T] extends [Shape]
    ? never
    : `${P} lacks a part it needs`
  : Inside<T, Shape, P>;
