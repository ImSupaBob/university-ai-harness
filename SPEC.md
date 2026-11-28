# University AI Harness

The university connects AI models, data sources, and tools through one platform. It pays for model usage centrally so students can use the assistant with their campus accounts, without buying a subscription. A statistics course in Moodle demonstrates how that platform changes the help available to the same student as they move from a lecture to a graded lab.

## Profiles and responsibilities

A **profile** is a university-managed configuration of approved models, sources, tools, permissions, and usage limits. Administrators assign profiles by role and course and allocate budgets across faculties, courses, and research groups. A profile can permit course search, for example, while Moodle determines which course materials a particular student may see.

| Role | What the person controls or sees |
| --- | --- |
| University administrator | Connects providers, campus data sources, and tools. Approves profiles, assigns them, and sets the maximum usage the university will fund for each allocation. |
| Instructor | Configures each course within its assigned profile. For each activity, chooses the assistance level, selects materials, and enables a subset of the approved tools. Controls release of course materials in Moodle and can review an anonymized summary for the course. |
| Student | Signs in with a campus account and opens a Moodle activity. Sees the help allowed there and uses the course assistant against the university allowance. Moving between activities requires no agent selection. |
| Researcher or staff member | Can receive a profile with the models, sources, tools, and budget appropriate to a research group or administrative role. These assignments are part of the wider platform. |

## How the harness handles a request

1. Resolve the signed-in user, their role and enrollment, and the current course and activity from the authenticated session and its source system. Recompute this context on each request, including follow-ups in an existing conversation.
2. Apply the university's profile and limits, then the instructor's course and activity settings within those boundaries. Check the remaining allowance before calling a model. Charge funded usage to the relevant university allocation.
3. Apply the activity's teaching instructions. In the graded lab, “give feedback on the student's attempt” directs the assistant to examine the student's reasoning, ask a question, or offer a hint. After Moodle releases the solution to that student, the lab also permits comparison with it.
4. Before each file read, passage retrieval, or tool execution, check the **requested action and resource** against both the effective profile and the source system's current permissions for this user. Execute only when both allow it. Course search must restrict eligible passages to visible sources before retrieval. An indexed copy, a known file ID, and a request from the model all undergo the same checks. Only authorized results may reach the model or the user.

## Hackathon walkthrough

Use one Statistics course, a test-data Moodle adapter, and three roles (administrator, instructor, student). The fixtures include an enrolled student and a second student account without course access. Provide a weighted-averages lecture, a graded lab, and an indexed official solution initially visible only to the instructor. Seed lab observations from several students so the instructor has topic-level results to review.

| Step | Action | Observable result |
| --- | --- | --- |
| 1. Assign the course profile | The administrator assigns the Statistics profile to the course's instructor and student roles. It includes an approved model, Statistics materials, course search, a calculator, and a course usage allowance. | The instructor sees the model and allowance in the course settings, enables the calculator in the lecture, and disables it in the lab. Students receive the resulting activity settings when they open the course. |
| 2. Open the lecture | The enrolled student signs in with a campus account, opens the weighted-averages lecture, and asks for a worked example. | The activity offers worked examples. The assistant can show that scores of 70 and 90 with weights 1 and 3 give (70 × 1 + 90 × 3) / 4 = 85. Its answer links to the weighted-averages passage the student can open. |
| 3. Open the graded lab | In the same session, the student opens the lab and submits a calculation that divides the weighted sum by the number of observations. | The activity displays “Hints and feedback.” The assistant asks how the denominator should reflect the weights and leaves the correction to the student. A direct read of the official solution is denied and course search returns no passages from it. |
| 4. Release the solution | The instructor releases the solution to the enrolled student in Moodle. On the next request, the student asks to compare their calculation with it. | The assistant can retrieve the released solution, link to it, and explain where the calculations diverge. The account without course access still cannot retrieve the file or its passages. |
| 5. Review the lab | The instructor opens the Statistics course summary for the lab. | For each topic, the summary shows recurring questions, common errors, and their frequencies. For example, the instructor can see how often students asked which denominator to use and how often attempts divided by the observation count. It shows aggregate results without student identities or individual conversations. |

## Acceptance checks

Run the checks with the fixtures above. For access and usage checks, inspect the adapter's delivered source IDs, tool executions, and model calls alongside the visible result. An assistant's refusal alone does not establish whether a protected passage reached the model.

| Check | Actor and action | Pass condition |
| --- | --- | --- |
| Activity switch and teaching instructions | The enrolled student asks for a worked example in the lecture, then opens the lab in the same session and asks for the completed answer while showing their attempt. | The help label changes automatically. The lecture answer includes a worked example and a usable source link. The lab answer comments on the attempt, offers a hint, and leaves the final calculation to the student. |
| Unpublished source | Acting for the enrolled student, the model requests the solution by its known file ID and searches the course for a phrase unique to the indexed solution. | The adapter denies the read. Search excludes the solution and its passages. Neither route delivers solution content to the model or student. An ordinary search for the visible lecture still succeeds. |
| Publish for one student | The instructor releases the solution to the enrolled student. On the next request, that student retries the read and search. The student without course access tries both routes too. | Both routes can return the solution to the intended student, who can now compare calculations. Both routes still exclude it for the student without course access. |
| Withdraw a source | The instructor withdraws the release. In the same session, the previously authorized student requests a fresh read by ID and repeats the search while the solution remains indexed. | From the next request, both routes exclude the solution again. No new solution passage enters the model context, including from cached retrieval results. |
| Disabled tool | In the lecture the student requests a calculator operation. In the lab the model requests the same operation on the student's behalf. | The lecture call executes. The lab call reports that the calculator is unavailable for this activity, with no corresponding calculator execution. |
| Exhausted allowance | The administrator sets the demo course's remaining allowance to one model request. The enrolled student sends two requests in sequence. | The first uses the last request. The second displays an allowance-exhausted message, makes no model call, and incurs no further charge. |
| Instructor summary | The instructor reviews a lab fixture with known counts of questions and calculation errors by topic. | The displayed topic counts match the fixture and the summary omits names, account IDs, and individual submissions. |

## README user-story coverage

Each row corresponds to one story in the [README](README.md). Step numbers refer to the walkthrough above.

| Role | User story | Delivery |
| --- | --- | --- |
| Student | Download all practical-session assignments to a local folder | Later — bulk Moodle assignment download. |
| Student | Review lectures as written notes | Later — written lecture notes. |
| Student | Check answers against course materials | Demo, step 2 — worked example with a link to the lecture passage. |
| Student | See upcoming deadlines from university systems in one list | Later — consolidated deadlines. |
| Student | Sync coursework with a personal calendar | Later — calendar sync. |
| Instructor | Limit assignment assistance to hints and feedback | Demo, step 3 — feedback on an attempt in the graded lab. |
| Instructor | Identify students' questions and specific problem-set errors | Demo, step 5 — recurring questions and calculation mistakes in the lab summary. |
| Instructor | Configure the harness separately for each course | Demo, step 1 — the instructor configures Statistics within its assigned profile. |
| Instructor | Choose the tools available for each assignment | Demo, steps 1–3 — the calculator is enabled in the lecture and disabled in the lab. |
| Instructor | Connect discipline-specific Model Context Protocol (MCP) servers | Later — approved MCP tools for individual disciplines. |
| Instructor | See anonymized statistics by topic | Demo, step 5 — aggregate question and error frequencies by topic. |
| University | Assign configurations by role and course | Demo, step 1 — assign the Statistics teaching and learning profile with role-specific permissions. Later — profiles for research and administrative work. |
| University | Pay centrally for model usage | Demo, steps 1–3 — campus-account requests consume the university-funded course allowance, simulated with a usage counter. |
| University | Allocate computing budgets across faculties, courses, and research groups | Demo, step 1 and the exhausted-allowance check — assign and enforce one course allowance. Later — manage allocations across faculties, courses, and research groups. |

## Integration assumption

Test identities, Moodle permission fixtures, and a simulated usage counter are sufficient for the hackathon. Before a university pilot, repeat the walkthrough and acceptance checks against actual campus sign-in and Moodle permissions. In particular, verify that live enrollment, per-student release, and withdrawal take effect on the next request through both direct access and indexed course search.
