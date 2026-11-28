# University AI Harness

## The idea

**The activity determines how the AI can help.** A student would open a lecture, lab, or assignment in Moodle and ask for help right there. The platform would use the student's role, the course, the activity, and its current rules to assemble the *agent harness* automatically. This is the environment that determines which sources the model can read, which tools it can use, and what kind of help it should offer. Moving to another activity would update that environment without asking the student to choose an agent.

A student working on a problem set may wonder whether they can afford the same AI tools as their classmates and whether asking for help would break the rules of the assignment. We propose that the university fund an AI assistant students can use through their campus accounts. Everyone enrolled in a course would get the same access to its assistant without having to buy a personal subscription, and each assignment would say what help is available.

The university would approve models and tools, connect systems such as Moodle, and set access and usage limits. Within those limits, instructors could decide what help each activity allows. Researchers and administrative staff could use the same platform with the data and tools their roles require.

For example, a student reading a statistics lecture could ask to see a worked example of a weighted average. When the same student opens a graded lab on that topic, the instructor's rules might allow hints and feedback on the student's calculation. The assistant could ask how the observations were weighted, while the official solution stays inaccessible. Once the instructor publishes the solution for review, the student could return to the same lab and compare the two calculations. The instructor could use recurring questions from the lab to plan the next class.

## Educational Policy as Code

The proposed harness would express university and course access rules as machine-readable policies. The language model could request a tool call. Before executing it, the runtime would check the requested action and resource against the user's authenticated role, Moodle permissions, and current activity. The tool would run only if those checks allow it.

For example, if a student asks to open the official solution, the runtime would check whether Moodle has released that file to that student. Before release, it would deny the read before the file reaches the model. After release, the same request could succeed. Course search would apply the same visibility rule to passages retrieved from the vector database.

An instruction such as “ask the student how they weighted their observations” guides the model's teaching style. The separate access policy controls whether the assistant can retrieve the instructor's worked solution.

## Features

| Feature | What it should do |
| --- | --- |
| Moodle integration | Respect each user's existing Moodle permissions when accessing courses, assignments, and files. Let students download all assignments from their practical sessions into a folder on their computer. |
| Course materials | Index each course's materials in a vector database. Retrieve relevant passages from sources the student has permission to read and link back to them in the answer. |
| Arena integration | Use problem-set results from Arena to show instructors which exercises students struggle with. Report specific errors and how often they occur so instructors can plan the next class around them. |
| Calendar | Bring exam dates, project deadlines, and other important course events into one view. |
| Reminders and summaries | Notify students about upcoming exams and deadlines. Provide a short digest of what is due, when, and for which course. |
| Interaction analytics | Record the questions students ask the assistant. Let instructors review recurring questions and see examples of difficulties students report while working on assignments. |
| Knowledge checks | Let instructors create targeted quizzes to check whether students understand a topic or have overcome a difficulty identified in a problem set. |
| Lecture notes | Turn lecture content into structured written notes that students can read and review. |
| System and user permissions | Let the university set which tools and data sources the platform can access. Within those boundaries, apply permissions for the individual user, their role, and their course enrollment. |
| Activity-based configuration | When a user opens an activity, derive the model, tools, sources, usage limits, and level of assistance from their permissions and the rules for that course and activity. Show the user what help is available there. |

## User stories

### Student

- As a student, I want to download all my practical-session assignments from Moodle into a folder on my computer so I can work on the files locally.
- As a student, I want written lecture notes so I can review the material in a format that is easier for me to use.
- As a student, I want answers grounded in my course materials so I can check an explanation against what my instructor taught.

### Instructor

- As an instructor, I want to set an assignment's assistance level to hints and feedback so students work through the task themselves and the agent is instructed to withhold complete solutions.
- As an instructor, I want to see the questions students ask and the specific errors they make on problem sets so I can plan my next class around the concepts they find difficult.

### University

- As a university administrator, I want to assign AI configurations by role and course so students, instructors, researchers, and staff get the appropriate models, tools, data access, and usage limits for their work.

## References

| Project | Relevance to our proposal |
| --- | --- |
| [Cogniti](https://cogniti.ai/) | Instructors build course assistants by choosing teaching materials and describing how the agent should respond to students. |
| [LearnWise AI](https://www.learnwise.ai/news-insights/who-controls-what-an-ai-tutor-can-access-in-your-lms) | Its tutor uses course enrollment and content visibility to determine which materials it can draw on for each student. |
| [Stanford AI Playground](https://uit.stanford.edu/aiplayground) | One campus account gives users access to several models. They can compare answers side by side or use an agent to search Stanford's administrative guide. |
| [CS50.ai](https://cs50.readthedocs.io/cs50.ai/) | The CS50 Duck offers hints while students debug code in their editor. It shows how a course can make permitted AI help available where students already work. |
| [Open WebUI for Education](https://openwebui.com/education) | Campus IT can host the workspace and choose which models, tools, and knowledge collections each class, department, or lab can use. |
| [Soria](https://soria.ai/platform/) | Teams can test and publish versions of an agent with its own sources and tools. Scheduled agents can deliver reminders and digests, a pattern relevant to our course calendar. |
