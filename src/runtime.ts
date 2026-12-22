import { realpathSync } from 'node:fs';
import { WeChatWatch } from './desktop/watch.js';
import { Jobs } from './jobs.js';
import { State } from './state.js';
import { Team } from './team.js';
import { Mcp, serverConfig } from './mcp.js';

export class Runtime {
  readonly state: State;
  readonly team: Team;
  readonly wechat = new WeChatWatch();
  readonly jobs: Jobs;
  readonly mcp: Mcp;
  readonly root: string;
  private notifications: string[] = [];

  constructor(options: { workspace?: string; servers?: unknown; pollMs?: number; idleMs?: number } = {}) {
    this.root = realpathSync(options.workspace ?? process.cwd());
    this.state = new State(this.root);
    this.team = new Team(options.pollMs, options.idleMs);
    this.jobs = new Jobs((owner, message) => {
      if (owner === 'lead' || this.team.list().some(m => m.name === owner && m.status === 'closed')) {
        this.notifications.push(message);
      } else this.team.send('background', owner, message);
    });
    this.mcp = new Mcp(serverConfig.parse(options.servers ?? {}), this.root);
  }

  drain(includeCron = true) {
    const due = includeCron ? this.state.due() : [];
    return [...this.notifications.splice(0), ...this.team.drain('lead'),
      ...due.map(entry => JSON.stringify({ cron: entry.id, prompt: entry.prompt }))];
  }

  async close() {
    this.wechat.stop();
    await this.team.close();
    this.jobs.close();
    await this.mcp.close();
    this.state.close();
  }
}
