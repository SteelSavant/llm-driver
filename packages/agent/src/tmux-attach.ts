/**
 * Decision logic for attaching to a tmux pane without fighting other clients
 * over the window size, and for fitting our own client back to the screen.
 */
import { tmuxAttachCommand, tmuxFitCommand, type TmuxPane } from './tmux.js';

export type TmuxAttachMode = 'control' | 'readonly';

export interface TmuxAttachPlan {
  override: { command: string; args: string[] };
  /** true when our client does not drive the window size */
  sharedSize: boolean;
  readonly: boolean;
}

/**
 * Chooses the tmux attach argv. Read-only clients never drive size; a control
 * client attaches size-neutral when another client is already present.
 * @param pane - target pane
 * @param mode - requested attach mode
 * @param existingClients - tmux clients already attached to the pane's session
 */
export function planTmuxAttach(
  pane: Pick<TmuxPane, 'socket' | 'paneId'>,
  mode: TmuxAttachMode,
  existingClients: number,
): TmuxAttachPlan {
  const readonly = mode === 'readonly';
  const others = existingClients > 0;
  return {
    override: tmuxAttachCommand(pane, { readonly, ignoreSize: !readonly && others }),
    sharedSize: others,
    readonly,
  };
}

export interface FitDeps {
  listClients: (socket: string, target: string) => Promise<{ tty: string; pid: number }[]>;
  run: (command: string, args: string[]) => Promise<void>;
}

/**
 * Finds our own tmux client by its pid and makes it count towards window size.
 * @returns false when no client with `ownPid` is attached
 */
export async function fitOwnClient(
  deps: FitDeps,
  socket: string,
  target: string,
  ownPid: number,
): Promise<boolean> {
  const own = (await deps.listClients(socket, target)).find((c) => c.pid === ownPid);
  if (!own) return false;
  const cmd = tmuxFitCommand(socket, own.tty);
  await deps.run(cmd.command, cmd.args);
  return true;
}
