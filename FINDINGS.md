# FINDINGS: LangGraph (Python), React Native

Open doc defects on the React Native section of the LangGraph (Python) docs (Android emulator; iOS not testable on Windows).

Stack: @copilotkit/react-native 1.93.1, @copilotkit/runtime 1.93.1, @ag-ui/client 1.0.6, react-native 0.88.1, react 19.3.0, expo 58.0.26, react-native-streamdown 0.3.0, react-native-worklets 0.14.2, @babel/core 7.29.13 (pinned, see #14) · copilotkit 0.1.97, ag-ui-langgraph 0.2.0, langgraph 1.3.5, langchain 1.7.1, langchain-openai 1.8.10 (backend/uv.lock) · Node 26.7.0, npm 12, Python 3.13 · Windows 11 Pro, Android emulator API 36 x86_64 · docs https://docs.copilotkit.ai/react-native/langgraph-python, snapshot 2026-12-09

Pages marked "not probed here yet" carry the status already reported for them; the first CI run confirms or clears each one.

### [Quickstart](https://docs.copilotkit.ai/react-native/langgraph-python)

**Dev blockers**

**#13 The quickstart's runtime hosts a BuiltInAgent, not a LangGraph agent.** Already reported (⚠️).
- **Doc:** `default: new BuiltInAgent({ ... })` in `server.ts`; "The runtime from the quickstart hosts a `BuiltInAgent`".
- **Result:** the chat works on CopilotKit's built-in agent. Serving a LangGraph graph is shown only on Readables ("Serve the agent with FastAPI"); the harness serves every guide page's graph that way (`backend/agent_server.py`, `ADDED:`).

**Minor notes**
- #4 Guide pages set `runtimeUrl = "http://localhost:8200/api/copilotkit"`; on the Android emulator `localhost` is the device (the comment points to the quickstart's `10.0.2.2`).

### [Prebuilt Components](https://docs.copilotkit.ai/react-native/langgraph-python/prebuilt-components)

**Minor notes**
- #14 A fresh install today resolves `@babel/core` 7.29.21 / `@babel/traverse` 7.29.20 (first seen with 7.29.16), which makes every reply rendered with `@copilotkit/react-native/components` crash (`[Worklets] Tried to synchronously call a Remote Function`, from `remend`). Pinned in the harness to 7.29.13 / 7.29.14. Same on every page using the prebuilt chat.
- #18 `react-native-streamdown` needs `react-native-worklets` Bundle Mode (Babel plugin, Metro config, a Metro patch), only described in that library's own guide. Same on Markdown Rendering.

### [Markdown Rendering](https://docs.copilotkit.ai/react-native/langgraph-python/custom-look-and-feel/markdown)

**Minor notes**
- #17 The message list the snippets plug into is left to the reader (harness list added). Same on Multimodal Attachments.

### [Components as Tools](https://docs.copilotkit.ai/react-native/langgraph-python/generative-ui/tool-based)

**Dev blockers**

**#20 The chart comes back with no bars.**
- **Doc:** "To check it, ask the agent for a bar chart of quarterly sales. The chart renders in the chat with the data from the agent."
- **Result:** "Show me a bar chart of quarterly sales" draws the chart box without bars every time (2 of 2 earlier probe runs, 2 CI runs). CI run 50748627866 (2026-12-21): title and Q1 to Q4, the agent says it used placeholder values. CI run 51050666687 (2026-12-22): only the title, and the agent asks for the sales figures. Cause not proven. The page mentions nothing else to set up.

### [Tool Call Rendering](https://docs.copilotkit.ai/react-native/langgraph-python/generative-ui/tool-rendering)

**Minor notes**
- #5 `tool_rendering_agent.py` stops after `get_weather` and never builds the agent (`create_agent`, `before_model`, `choice`, `randint` imported, unused).

### [State Rendering](https://docs.copilotkit.ai/react-native/langgraph-python/generative-ui/state-rendering)

**Dev blockers**

**#1 No researcher agent: the progress view never moves.** Already reported (❌).
- **Doc:** "To check it, ask the researcher agent to write a report. The status line and the counter change while the agent runs, and the draft grows as the agent updates `draft` in its state." The frontend reads `ResearchState` (`status`, `draft`, `completed`, `total`); the agent shown is the Shared State notes agent (`tools=[set_notes]`, `PreferencesInjectorMiddleware()`), neither defined on the page (#7).
- **Result:** the agent writes the report in the chat, but `ResearchProgress` stays at "Idle" / "0 of ? complete" (earlier CI probe); nothing on the page writes those keys.

### [Shared State](https://docs.copilotkit.ai/react-native/langgraph-python/shared-state)

**Dev blockers**

**#7 `set_notes`, `PreferencesInjectorMiddleware` and the `AgentState` with notes and preferences are never shown, on the page or any linked page** (the page defines two other `AgentState` classes). Already reported (❌).
- **Doc:** `shared_state_read_write.py` shows only `create_agent(..., tools=[set_notes], middleware=[CopilotKitMiddleware(), PreferencesInjectorMiddleware()])`; its imports, `AgentState`, `set_notes` and `PreferencesInjectorMiddleware` are left to the reader.
- **Harness:** the missing pieces are added in `backend/shared_state_read_write.py` (`ADDED:`).
- **Harness note (not a doc finding):** in CI runs 47693036132 and 47770172347 a red `[CopilotKit] Error (runtime_info_f…)` pill showed on load and the agent never replied. A local check of the harness runtime on CopilotKit 1.91.0 (2026-12-07) answers `GET /shared-state/api/copilotkit/info` with 200, and State Rendering (same backend and provider wiring) replies, so the error is harness/runtime-side, still to be debugged before a retake.

### [Render agent state in your app](https://docs.copilotkit.ai/react-native/langgraph-python/shared-state/rendering-in-app)

**Dev blockers**

**#21 The page is frontend only: nothing tells the LangGraph agent how to add a task to the board.**
- **Doc:** "Ask the agent to add a task called "Write the launch post". A new item appears on the board." / "Each time the agent changes its state, whether from a tool call, a step in your agent, ..."
- **Result:** the page shows only `TaskBoard.tsx` and `App.tsx`. No agent tool, state setup or LangGraph code that writes `items`, here or on the linked Shared State page, so the reader has to guess the whole agent side.

### [Pausing the Agent for Input](https://docs.copilotkit.ai/react-native/langgraph-python/human-in-the-loop/useInterrupt)

**Minor notes**
- #6 `interrupt_agent.py` stops after `schedule_meeting` and never builds the agent.
- #19 `interrupt_agent.py` uses `ZoneInfo("America/Los_Angeles")`, which needs the `tzdata` package on Windows; the page doesn't say so.

### [Headless Interrupts](https://docs.copilotkit.ai/react-native/langgraph-python/human-in-the-loop/headless)

**Minor notes**
- #9 The agent shown is `frontend_tools.py`, which never pauses; the interrupt agent is on Pausing the Agent for Input (linked), used here.

### [Governed Action Approval UI](https://docs.copilotkit.ai/react-native/langgraph-python/human-in-the-loop/governed-actions)

**Minor notes**
- #12 useInterrupt path: `agent.py` shows only the `send_email` tool; the agent around it and `deliver_email` are left to the reader.

### [Agent Read-Only Context](https://docs.copilotkit.ai/react-native/langgraph-python/shared-state/agent-readonly)

**Minor notes**
- #8 `readonly_state_agent_context.py` shows the `create_agent(...)` call without its imports.

### [Readables](https://docs.copilotkit.ai/react-native/langgraph-python/agent-app-context)

**Dev blockers**

**#10 The frontend code is web React (Next.js), not React Native.** Already reported (❌, both Custom Graph and Prebuilt agent); not probed here yet.
- **Doc:** `YourComponent.tsx` starts with `"use client" // only necessary if you are using Next.js with the App Router.`, imports `useAgentContext` from the web package `@copilotkit/react-core/v2` and returns `<>...</>` (bare text, which throws on React Native).
- Also: the custom-graph `AgentState` body is only a comment (SyntaxError) and no graph is built from `chat_node`.
- **Harness:** React Native screens in `MyCopilotApp/pages/readables-*/`, graph completed in `backend/readables_graph.py` (`ADDED:`).

### [Configurable](https://docs.copilotkit.ai/react-native/langgraph-python/configurable)

**Dev blockers**

**#15 The frontend half is sent to Agent Config, which has only web (Next.js) code.** Already reported (❌); not probed here yet.
- **Doc:** "UI preferences the model should see: Publish them with your frontend's agent-context API; see Agent Config"; Agent Config's Code tab is the web demo only (#3). The page itself gives Python fragments only (`graph` and `AgentState` are never defined).
- **Harness:** `build_agent` around the Frontend Tools graph (`backend/configurable_main.py`, `ADDED:`), app screen `MyCopilotApp/pages/configurable/`.

### [Subgraphs](https://docs.copilotkit.ai/react-native/langgraph-python/subgraphs)

**Dev blockers**

**#16 No frontend code: the sentence ends at a colon.** Already reported (❌).
- **Doc:** "All you need to do is subscribe to the agent state in your frontend:" is followed by nothing; the Code tab beside the demo shows the Sub-agents web demo (`subagents.py`, Next.js `page.tsx`), no subgraph and nothing for React Native.
- Doc-only clip (nothing to run).

### [Guardrails & DLP](https://docs.copilotkit.ai/react-native/langgraph-python/guardrails)

**Minor notes** (owner 2026-12-22: ✅, was ❌)
- #11 `screen_input`, `redact_sensitive` and `tool_call_allowed` are left for the reader to write (comments say "your classifier or rules", "your DLP pass", "your policy"); "Try it" uses only `PIIMiddleware`. `tools=[...]` is a placeholder: copied as is, `create_agent` raises `ValueError: The first argument must be a string or a callable with a __name__` (harness: `tools=[]`).
- The page has no framework-specific React Native wiring for its agent (the quickstart hosts a `BuiltInAgent`, #13); the harness serves it like the other guide pages.
- Checked 2026-12-22 without a model call (harness agent against a stub API, langchain 1.7.1): "My email is jane@example.com" reaches the model as "My email is [REDACTED_EMAIL]", as "Try it" says. Not filmed on the device yet.

### [Sub-agents](https://docs.copilotkit.ai/react-native/langgraph-python/multi-agent/subagents)

**Dev blockers**

**#2 No React Native frontend for the delegation log.** Already reported (❌).
- **Doc:** "On the frontend, the delegation log is a reactive render of the `delegations` slot", no code; the Code tab has only the web (Next.js) app (`page.tsx` with `"use client"` and `@copilotkit/react-core/v2`, `delegation-log.tsx`, `route.ts`).
- **Harness:** `MyCopilotApp/pages/subagents/src/DelegationLog.tsx` (`ADDED:`) renders `delegations` with the Shared State page's `useAgent` pattern; the agent is the Code tab's `subagents.py`.

### [Agent Config](https://docs.copilotkit.ai/react-native/langgraph-python/agent-config) (linked from Configurable)

**Dev blockers**

**#3 No React Native frontend.**
- **Doc:** "your UI will own a typed config object that the agent reads on every run" and "Change the tone in your UI and send a message. The next reply uses the new tone.", but no UI code; the Code tab has only the web (Next.js) app (`page.tsx` with `<CopilotKit>` from `@copilotkit/react-core/v2`, `config-card.tsx` built from `<select>` elements, plus `demo-layout` / `config-context-relay` modules it imports and never shows).
- **Confirmed by harness:** `MyCopilotApp/pages/agent-config/src/ConfigCard.tsx` (`ADDED:`) publishes `{ tone, expertise, responseLength }` with `useAgentContext`; the agent is the Code tab's `agent_config_agent.py`.
