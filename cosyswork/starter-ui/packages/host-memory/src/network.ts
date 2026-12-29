/** A network in memory, for tests: devices that are on it reach each other, and it can be made to fail. */
import { inbox, type Host, type Wire } from '@app/contract';

export interface Network {
  /** Puts a device on the network. Give this to `createMemoryHost`. */
  join(): Pick<Host, 'dial' | 'listen'>;
  /** Ends every connection after this many more messages, until it is null again. */
  cutAfter: number | null;
}

export function createNetwork(): Network {
  const devices = new Map<string, (wire: Wire) => void>();
  const network: Network = {
    cutAfter: null,
    join() {
      const url = `ws://device-${devices.size + 1}`;
      devices.set(url, () => {});
      return {
        async dial(to) {
          const answer = devices.get(to);
          if (!answer) throw new Error(`no answer from ${to}`);
          const [here, there] = connect(network);
          answer(there);
          return here;
        },
        async listen(answer) {
          devices.set(url, answer);
          return [url];
        },
      };
    },
  };
  return network;
}

function connect(network: Network): [Wire, Wire] {
  const ends = [inbox(), inbox()] as const;
  let open = true;
  const close = () => {
    open = false;
    for (const end of ends) end.end();
  };
  const wire = (mine: number): Wire => ({
    next: ends[mine]!.next,
    close,
    async send(message) {
      await Promise.resolve();
      if (network.cutAfter !== null && (network.cutAfter -= 1) < 0) {
        network.cutAfter = 0;
        close();
      }
      if (!open) throw new Error('the connection is closed');
      ends[1 - mine]!.put(typeof message === 'string' ? message : Uint8Array.from(message));
    },
  });
  return [wire(0), wire(1)];
}
