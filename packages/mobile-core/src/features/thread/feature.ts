import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createThreadCommands } from "./commands.ts";
import { threadContract } from "./contract.ts";
import { headerTopic } from "./header.ts";
import { requestsTopic } from "./requests.ts";
import { createThreadServices } from "./services.ts";
import { stepTopic } from "./stepTopic.ts";
import { timelineTopic } from "./timelineTopic.ts";

/** One chat: its conversation, what waits on the reader, and its header. */
export function threadFeature(core: PhoneCore): Feature {
  const services = createThreadServices(core);
  return implementFeature(threadContract, {
    topics: {
      timeline: (params) => timelineTopic(services, params),
      step: (params) => stepTopic(services, params),
      requests: (params) => requestsTopic(services, params),
      header: (params) => headerTopic(services, params),
    },
    commands: createThreadCommands(services),
  });
}
