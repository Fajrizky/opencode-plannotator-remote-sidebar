import type { Plugin } from "@opencode/plugin"
import {
  getSessionDetail,
  listLiveSessions,
  submitSessionDecision,
  isObject,
} from "./plannotator"

export const RPC_ID = "plannotator-remote-sidebar"

const RPC_DEFINITION = {
  id: RPC_ID,
  methods: {
    listSessions: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          sessions: { type: "array" },
        },
        required: ["sessions"],
        additionalProperties: true,
      },
    },
    getSession: {
      input: {
        type: "object",
        properties: {
          reviewId: { type: "string" },
        },
        required: ["reviewId"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          session: { type: ["object", "null"] },
        },
        required: ["session"],
        additionalProperties: true,
      },
    },
    submitDecision: {
      input: {
        type: "object",
        properties: {
          port: { type: "number" },
          reviewId: { type: "string" },
          action: { type: "string", enum: ["approve", "deny", "feedback", "done"] },
          feedback: { type: "string" },
        },
        required: ["port", "reviewId", "action"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          status: { type: "number" },
          message: { type: "string" },
        },
        required: ["ok", "status", "message"],
        additionalProperties: true,
      },
    },
  },
  events: {},
} as const

export default {
  id: RPC_ID,
  async setup(ctx) {
    const options = { directory: ctx.location.directory }
    await ctx.rpc.register(RPC_DEFINITION, {
      async listSessions(input: unknown) {
        if (!isObject(input) || Object.keys(input).length) return { sessions: [] }
        return { sessions: await listLiveSessions(options) }
      },
      async getSession(input: unknown) {
        return { session: await getSessionDetail(input, options) }
      },
      async submitDecision(input: unknown) {
        return submitSessionDecision(input, options)
      },
    })
  },
} satisfies Plugin.Plugin
