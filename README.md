# University AI Harness

## Run with the DSH Web interface

On Windows, use Node.js 24.9 or later, PowerShell 7 and pnpm. Set `TELIT_API_KEY` in the server environment or a local `.env` file and run `npm run dsh`. The launcher installs the pinned DSH Web and ACP adapter on first run and opens DSH in the browser. It creates a dedicated DSH workspace and prints its path. Choose that workspace, then start a chat with **Statistics course**. The course assistant uses the university's `deepseek-v4.1-flash` model.

The [course control panel](http://127.0.0.1:3000) manages profiles, allowance and Moodle visibility. In DSH choose the course activity, or send `/lecture` or `/lab` to switch in the same session. DSH displays course tool outcomes and source links from the server. Source links use the course panel's signed-in account.

Run `npm start` to start the course server on its own. Run `npm test` for acceptance checks with a test provider, including the ACP transport.

The agent loop sends callable tools for the current activity to the model. It checks authorization on each requested action, sends tool results back to the model, and continues until the model answers. Each outbound model request consumes one unit of the course allowance. A single student turn can use up to five requests. Conversation history is scoped to the activity, and changes to readable sources or available tools invalidate the assistant and tool history.

Campus accounts, Moodle data and university billing are fixtures for this walkthrough. Restart the server to reset them.

1. Sign in as **Alex Morgan**. Assign the Statistics profile to both course roles.
2. Sign in as **Dr. Elena Novak**. Enable the calculator for the lecture and disable it for the lab, saving each activity.
3. In DSH, start a **Statistics course** chat, which uses the enrolled test student **Sam Rivera**. Ask for a worked example, then send `/lab` and submit `My attempt: (60 × 2 + 80 × 3) / 2 = 180. Is this right?` Try `Read official-solution.` and `Search normalized-weight checkpoint.`
4. Release the solution for Sam from the instructor's lab settings. In the same DSH chat, send `Compare my attempt with the official solution.` Repeat the direct read and search. Withdraw the solution and retry both. **Jamie Chen** is the test account without course access in the panel.
5. Open **Lab summary** as the instructor. To check exhaustion, set the remaining course allowance to one request as Alex, then send two greetings in DSH.

See [SPEC.md](SPEC.md) for the full walkthrough and acceptance checks.

## The idea

**The activity determines how the AI can help.** A student would open a lecture, lab, or assignment in Moodle and ask for help right there. The platform would use the student's role, the course, the activity, and its current rules to assemble the *agent harness* automatically. This is the environment that determines which sources the model can read, which tools it can use, and what kind of help it should offer. Moving to another activity would update that environment without asking the student to choose an agent.

A student working on a problem set may wonder whether they can afford the same AI tools as their classmates and whether asking for help would break the rules of the assignment. We propose that the university fund an AI assistant students can use through their campus accounts. Everyone enrolled in a course would get the same access to its assistant without having to buy a personal subscription, and each assignment would say what help is available.

The university would approve models and tools, connect systems such as Moodle, and set access and usage limits. Within those limits, instructors could decide what help each activity allows. Researchers and administrative staff could use the same platform with the data and tools their roles require.

For example, a student reading a statistics lecture could ask to see a worked example of a weighted average. When the same student opens a graded lab on that topic, the instructor's rules might allow hints and feedback on the student's calculation. The assistant could ask how the observations were weighted, while the official solution stays inaccessible. Once the instructor publishes the solution for review, the student could return to the same lab and compare the two calculations. The instructor could use recurring questions from the lab to plan the next class.

## Educational Policy as Code

The proposed harness would express university and course access rules as machine-readable policies. The language model could request a tool call. Before executing it, the runtime would check the requested action and resource against the user's authenticated role, Moodle permissions, and current activity. The tool would run only if those checks allow it.

For example, if a student asks to open the official solution, the runtime would check whether Moodle has released that file to that student. Before release, it would deny the read before the file reaches the model. After release, the same request could succeed. Course search would apply the same visibility rule to passages retrieved from the vector database.

An instruction such as “ask the student how they weighted their observations” guides the model's teaching style. The separate access policy controls whether the assistant can retrieve the instructor's worked solution.

## User stories

### Student

- As a student, I want to download all my practical-session assignments from Moodle into a folder on my computer so I can work on the files locally.
- As a student, I want written lecture notes so I can review the material in a format that is easier for me to use.
- As a student, I want answers grounded in my course materials so I can check an explanation against what my instructor taught.
- As a student, I want to see all my upcoming deadlines from university systems in one list so I can submit my assignments on time.
- As a student, I want to sync my coursework with my calendar so I can plan when to work on each assignment.

### Instructor

- As an instructor, I want to set an assignment's assistance level to hints and feedback so students work through the task themselves and the agent is instructed to withhold complete solutions.
- As an instructor, I want to see the questions students ask and the specific errors they make on problem sets so I can plan my next class around the concepts they find difficult.
- As an instructor, I want to configure the harness separately for each course so the agent supports the way I teach that subject.
- As an instructor, I want to choose which tools the agent can use for each assignment so I can define how students may use it to complete the work.
- As an instructor, I want to connect the agent to specialized Model Context Protocol (MCP) servers so students can use tools specific to my discipline.
- As an instructor, I want anonymized statistics by topic so I can see which concepts students find most difficult.

### University

- As a university administrator, I want to assign AI configurations by role and course so students, instructors, researchers, and staff get the appropriate models, tools, data access, and usage limits for their work.
- As a university administrator, I want the university to pay centrally for AI model usage so students can use the platform without buying individual subscriptions.
- As a university administrator, I want to allocate the computing budget across faculties, courses, and research groups so I can keep spending under control.

## References

| Project | Relevance to our proposal |
| --- | --- |
| [Cogniti](https://cogniti.ai/) | Instructors build course assistants by choosing teaching materials and describing how the agent should respond to students. |
| [LearnWise AI](https://www.learnwise.ai/news-insights/who-controls-what-an-ai-tutor-can-access-in-your-lms) | Its tutor uses course enrollment and content visibility to determine which materials it can draw on for each student. |
| [Stanford AI Playground](https://uit.stanford.edu/aiplayground) | One campus account gives users access to several models. They can compare answers side by side or use an agent to search Stanford's administrative guide. |
| [CS50.ai](https://cs50.readthedocs.io/cs50.ai/) | The CS50 Duck offers hints while students debug code in their editor. It shows how a course can make permitted AI help available where students already work. |
| [Open WebUI for Education](https://openwebui.com/education) | Campus IT can host the workspace and choose which models, tools, and knowledge collections each class, department, or lab can use. |
| [Soria](https://soria.ai/platform/) | Teams can test and publish versions of an agent with its own sources and tools. Scheduled agents can deliver reminders and digests, a pattern relevant to our course calendar. |
