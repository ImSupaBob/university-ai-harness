# University Agent Workspace

A single-university platform for publishing versioned agents. Administrators configure routes, tools, Skills, permissions, policies, and run budgets. Users open a published agent from the catalog and chat in their own account.

## Start with Docker Compose

1. Copy `.env.example` to `.env`. Set `APP_ORIGIN` to the exact browser origin and add approved model or MCP endpoints to `CONNECTIONS_JSON`. If port 3000 is occupied, set `PORT=39052` and `APP_ORIGIN=http://localhost:39052`.
2. Start the application and its database.

   ```sh
   docker compose up --build -d
   docker compose exec app npm run admin:init -- admin@example.edu
   ```

3. Open the activation link printed by the command, choose a password, and sign in. The default local workspace is at [localhost:3000](http://localhost:3000).
4. In **Administration → Models**, register a model profile. In **Agents**, create a draft, enter instructions, and add the model to its route. Use **Test in chat**, then publish. Use **Accounts** to create invitations and **Access** on the agent to assign them.

For a networked pilot, serve the app over HTTPS through the university's reverse proxy, configure the database credentials and back up the PostgreSQL volume. Set matching values for `POSTGRES_PASSWORD` and `COMPOSE_DATABASE_URL` when changing the Compose database password. Configure the proxy for streaming responses on `/api/runs/*/events`. Set `TRUST_PROXY` to the proxy's IP addresses or CIDRs if the app should use its forwarded client addresses.

## Connections

`CONNECTIONS_JSON` is an operator-managed map of approved connections. Each entry has a `kind` of `model` or `mcp`, a `url`, and an optional `tokenEnv` naming a secret environment variable. The UI exposes connection identifiers and origins.

```json
{
  "cloud": { "kind": "model", "url": "https://api.openai.com/v1", "tokenEnv": "OPENAI_API_KEY" },
  "campus-tools": { "kind": "mcp", "url": "https://tools.example.edu/mcp", "tokenEnv": "CAMPUS_MCP_TOKEN" }
}
```

- The model connection uses streaming Chat Completions. Register its provider model identifier, output limit field, and tool support. Providers must honor the output cap. Select **Request usage in the stream** if the provider supports it. A call with missing usage consumes the entire reserved amount.
- MCP connections use Streamable HTTP with optional service bearer tokens. Register the server in **Tools & MCP**, synchronize its tools, and select tools in each agent. Workspace and agent policies combine using the stricter decision. Review a tool's side effects before classifying it as read-only. Synchronize and republish after a tool schema changes.
- Import a `SKILL.md` with YAML `name` and `description` plus optional text references in **Skills**. Agents use the attached revision and load its instructions or files on demand.

## Subjects and learning tools

Invite students and teachers in **Administration → Accounts**. In **Subjects**, create a subject, assign teachers and students, and attach the agents that will appear on its card. Teachers use **Agent Harness** to register their own models on approved connections and create, test, and publish agents. Shared model profiles are read-only for teachers. Deleting an agent preserves its chat history and models. Remove a model from active routes and analysis settings before deleting it.

The **Moodle (demo)** tool returns recorded course descriptions, classes, and deadlines from local fixtures. Linking a subject to one of the sample courses filters that member's calendar to their linked samples. Student statistics show sample figures.

Select an enabled model under **Administration → Subjects → Chat analysis model**. Teachers use **Questions → Refresh analysis** to analyze student conversations opened from the subject card. Each refresh processes up to six new or changed chats. Attach **Course questions and difficulties** to a recommendation agent to give it access to summarized questions and difficulties from subjects taught by its current user. Teachers open the agent's chat and write their own request.

## Project tools

Attach **read**, **edit**, **write**, and **bash** to an agent and publish the configuration. In a conversation, open **Workspace** to upload files or folders, preview images, and download results. Each conversation holds its own files. The workspace accepts up to 500 files, 2 MB per file and 8 MB total.

- **read** reads UTF-8 text by line range and previews PNG, JPEG, GIF, and WebP. To pass images to a model, enable **Supports image inputs** on a compatible model profile. Images up to 512 KB are sent to vision-capable profiles.
- **edit** replaces one exact, unique occurrence in an existing text file. **write** creates or replaces the complete file.
- **bash** runs local commands with Bash, Node.js, Python, Git and ripgrep. The sandbox starts from the conversation's files, has a 30-second maximum command timeout and no network, and saves regular files after execution. Install project-specific dependencies when building the sandbox image.

The workspace policy defaults to allowing **read** and requiring confirmation for **edit**, **write**, and **bash**. Select a different workspace policy in **Tools & MCP** and tighten it on individual agents as needed.

Build the sandbox image on the host that runs Docker.

```sh
docker build -f runner/Dockerfile -t harness-workspace:local .
```

For a native app process, set `WORKSPACE_BASH_IMAGE=harness-workspace:local`. For Compose, start the sandbox supervisor on a Docker host with `npm run workspace:runner` and set `WORKSPACE_BASH_IMAGE` and a `WORKSPACE_BASH_TOKEN` of at least 24 characters in its environment. The supervisor listens on `127.0.0.1:39054` by default. Set `WORKSPACE_RUNNER_BIND` and `WORKSPACE_RUNNER_PORT` for a private interface reachable by the app. Set `WORKSPACE_BASH_URL` to the supervisor's `/bash` endpoint and configure the same token on the app. The supervisor launches each command in a fresh container without filesystem mounts from the host.

## Develop and verify

Use Node.js 24 and a PostgreSQL instance with an empty application database. Set `DATABASE_URL` and `APP_ORIGIN` in `.env`.

```sh
npm ci
npm run build
npm run admin:init -- admin@example.edu
npm start
```

`npm run dev` rebuilds the web bundle on startup and watches server imports. `npm run typecheck` checks the frontend and backend. Set `TEST_DATABASE_URL` to a disposable PostgreSQL database before running `npm test` for the full integration suite. It creates and removes a temporary schema and starts local fixtures for the model and MCP. Before admitting pilot users, repeat the publish, chat, and tool approval flow against the university's approved endpoints.
