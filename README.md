# University AI Harness

A proposed platform that lets a university configure an AI assistant for each course and user role. Instructors define the materials and kinds of help available for an assignment. Students use the assistant alongside their Moodle coursework.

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
| Course-specific configurations | Configure the model, tools, data sources, usage limits, and level of AI assistance for each course. For example, an instructor can enable hints and feedback on a student's attempt for a particular assignment. |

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
