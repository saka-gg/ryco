import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { agentsTopic } from "./agents.ts";
import { artifactsTopic } from "./artifacts.ts";
import { createThreadCommands } from "./commands.ts";
import { threadContract } from "./contract.ts";
import { findTopic } from "./find.ts";
import { forkTopic } from "./fork.ts";
import { goalTopic } from "./goal.ts";
import { headerTopic } from "./header.ts";
import { pullRequestWatchTopic } from "./pullRequestWatch.ts";
import { requestsTopic } from "./requests.ts";
import { threadServices } from "./services.ts";
import { stepTopic } from "./stepTopic.ts";
import { threadTexts, threadWords } from "./texts.ts";
import { timelineTopic } from "./timelineTopic.ts";

/** One chat: its conversation, what waits on the reader, and its header. */
export function threadFeature(core: PhoneCore): Feature {
  const services = threadServices(core);
  return implementFeature(threadContract, {
    topics: {
      words: () => ({
        read: () => ({ state: threadWords(threadTexts.read()), lists: {} }),
        subscribe: threadTexts.subscribe,
      }),
      timeline: (params) => timelineTopic(services, params),
      step: (params) => stepTopic(services, params),
      requests: (params) => requestsTopic(services, params),
      header: (params) => headerTopic(services, params),
      find: (params) => findTopic(services, params),
      agents: (params) => agentsTopic(services, params),
      goal: (params) => goalTopic(services, params),
      pullRequestWatch: (params) => pullRequestWatchTopic(services, params),
      artifacts: (params) => artifactsTopic(services, params),
      fork: (params) => forkTopic(services, params),
    },
    commands: createThreadCommands(services),
  });
}
