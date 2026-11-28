# Hackathon collaboration

Each team member describes their idea to the coding agent they normally use. The agent manages the branch, coordinates with other contributors, verifies the work, and handles the merge. The Git remote `origin` is the team's shared record. The README describes the project idea, and the HTML files in the repository root are mockups. Choose the stack and verification commands based on the task and the current code.

## Before editing

1. Run `git fetch origin --prune`. For a new idea, create a branch named `work/<id>` from `origin/main` and push it. For `<id>`, use a short name for the idea with a unique suffix. When continuing an idea, reuse its branch. If the working tree contains someone else's changes, use `git worktree` to create a separate working tree.
2. Read the entries on `origin/coordination`. To add your entry, create a separate temporary worktree at the tip of that branch. If the coordination branch does not exist yet, start from `origin/main`. In that worktree, create `active/<id>.md` with a single line, such as `work/course-search-a81f | find a course by name | list of courses`. Commit only that entry and run `git push origin HEAD:refs/heads/coordination` from the same worktree.
3. If another agent updates the branch first, fetch the latest tip, reread the entries, reapply **only your change** on top of that tip, and push normally. Follow the same procedure when removing your entry. After your push succeeds, compare your idea with all active entries. Keep `coordination` separate from `main`.

## When ideas overlap

- Several contributors may need to edit the same file. If the intended changes are compatible, continue on your branch. Push completed parts of the work so teammates can review them.
- If someone is already working on the requested outcome, check their published branch against the request. Add only what is missing on your branch, or verify what is already complete. If their work covers the entire request and is still in progress, tell the team member which branch to follow and remove your coordination entry.
- If requirements conflict, ask the team member one specific question and propose a resolution. Set the disputed part aside until they reply. You can continue with the rest of the work.

## Before finishing

Fetch the latest changes from `origin`, bring your work up to date with `main`, and verify the affected scenarios, including behavior added by teammates. Resolve merge conflicts yourself when the intended changes are compatible. Merge the verified result into `main` with a normal push, or use a pull request if the repository requires one. If `main` advances in the meantime, integrate the new changes and verify again. Preserve the published history of both shared branches.

Once the merge is confirmed or the idea is canceled, remove your entry from `coordination`. While a pull request is awaiting required approval, keep the entry and include a link to the pull request. Tell the team member what you completed, what you verified, and where to find the result. If Git access or a required check blocks progress, identify the step where work stopped.
