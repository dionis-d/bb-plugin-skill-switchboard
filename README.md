# Skills Manager

Open **Skills Manager** in the BB sidebar. Choose an author from **All authors**, type part of a skill name, and expand a row to see its installation paths. A skill can appear under each of its declared authors. When author metadata is missing, the plugin uses the repository owner recorded by the skills CLI and labels that group **source owner**. Unattributed skills appear under **Unknown author**.

In **Project**, choose a BB project to inspect its project-scoped skills by name, author and installation path. Select a local project or browse to its directory to manage installed copies.

| View | What a switch changes |
| --- | --- |
| Global | Installed copies on the BB server machine |
| Project | Copies in supported agent directories under the absolute project path you enter |
| Skills folder | Copies in one selected local skill collection |
| Thread & children | Skills available to a BB thread and its descendants in new provider sessions |

![Skills Manager showing installation actions and two Angular skills](docs/skills-manager.png)

Expand a row to see its installation paths.

## Manage installations

Choose **Install with npx**, select the project folder and enter a source. The BB terminal runs `npx skills add <source>` interactively so you can choose the skills, agents and installation method. In Global it passes `-g`. **BB registry** searches BB's catalog and installs to BB's default location.

Use **Create skill** to write a new skill in a selected installation directory. Expand a skill and choose **Manage** next to a path to edit its description and Markdown instructions, open its folder, or review an update. For a link, choose whether to edit its shared target or make an independent copy.

**Update with npx** opens a terminal for a tracked skill in Global or Project. **Review update** compares the selected copy with an HTTPS Git repository or local source folder. Enter a source to connect an untracked installation. When a common baseline is unavailable, choose **Keep local** or **Use source** for each difference. Applying the review records the source and its file hashes for later comparisons. Disabled copies stay parked during review.

Choose **Delete** beside **Enable** or **Disable** to move one installed skill to **Trash**. If the skill has several copies, choose its installation path first. For bulk removal, expand rows and select installation paths. Restore preserves the enabled or disabled state. If the original path is occupied, enter another folder name. Permanent deletion is available in Trash.

## Installed skills

In **Skills Manager**, choose **Skill usage** beside the heading to see the last completed scan and its timestamp. The ranking covers up to 200 threads from the thread picker. **Threads** counts each thread once per skill. **Load events** counts recorded instruction blocks, successful Skill tool calls and confirmed skill file reads. Coverage depends on what the provider records. Select **Refresh** to scan again. A successful refresh replaces the saved summary. If it fails, the previous results stay available. **Back to skills** returns to your selected location and filters.

The pinned `skills` npm package supplies the agent directory registry. Project discovery also includes `.bb/skills`. The panel finds `SKILL.md` directly under skill folders and one level of categories. Global and Project group copies with the same relative folder name in the selected scope. Project directory links are followed when the collection stays inside the project.

**Disable** moves the skill directory or link into a sibling directory. For example, `.claude/skills/demo` moves to `.claude/.skills.bb-disabled/demo`. **Enable** restores the original path, including local edits. If an installer recreates the original while the skill is disabled, both copies are kept and the view shows a conflict. Compare their contents before choosing which to keep. To recover manually after removing the plugin, move a parked entry back to its unoccupied original path.

## Access and privacy

Use the plugin with trusted BB users and directories. Anyone permitted to use its controls can request a directory on the BB server and manage skill files with the server account's filesystem permissions. Disk changes also affect other agents using that installation. A skills switch controls discovery and leaves the underlying files readable to anyone with filesystem access.

The plugin reads skill manifests and skills CLI lockfiles locally. Its panel can expose installation paths, authors, thread titles and thread IDs to people using that BB instance. Thread exclusions persist as BB thread metadata. Use a demo workspace for public screenshots.

## Thread settings

Choose a thread by title or ID. The patched runtime supports Codex and Claude Code. A descendant inherits exclusions from every ancestor. Follow the thread link beside an inherited skill to re-enable it at its source. This setting takes effect on a new provider session. Previously supplied skill content can remain in conversation history.

When a provider cannot hide an inherited skill, BB blocks the start before dispatch. The plugin view lists the skills and links to the threads where they were disabled. Re-enable them there and retry. Claude Code manages its own namespaced plugin skills at plugin level. Stock BB can show a thread catalog and identifies when thread switches require the patched runtime.

## Installation from the BB marketplace

Find **Skills Manager** in BB's plugin marketplace and select **Install**. Open it from the sidebar. Global, Project and Skills folder switches work on stock BB. Thread & children can list the thread catalog on stock BB. Enforcing per-thread exclusions requires the optional runtime patch described below.

## Build from source

Use BB 0.51 or later, Plugin SDK 0.6.216 or later, and Node.js 22.20 or later.

```sh
npm ci
npm test
npm run typecheck
npm run build
bb plugin install . --yes
```

To rebuild the patched runtime, apply the [runtime patch](runtime/bb-0.51.0.patch) to a clean BB source checkout at tag `desktop-v0.51.0`. With the plugin directory beside the BB checkout, run these commands from the BB checkout.

```powershell
git apply ../bb-plugin-skill-switchboard/runtime/bb-0.51.0.patch
pnpm install --frozen-lockfile
pnpm --filter @bb/desktop run package:win
```

To activate this optional build, quit the running BB desktop app at a planned restart and open `apps/desktop/release/win-unpacked/bb.exe` from the patched build using your usual BB environment.

## CLI

```powershell
bb plugin run skill-switchboard install owner/repo --project 'C:\projects\example'
bb plugin run skill-switchboard update demo --global
bb plugin run skill-switchboard remove 'C:\projects\example\.agents\skills\demo' --project 'C:\projects\example'
bb plugin run skill-switchboard list --global
bb plugin run skill-switchboard list --project 'C:\projects\example'
bb plugin run skill-switchboard disable demo --folder 'C:\projects\example\.agents\skills'
bb plugin run skill-switchboard enable demo --folder 'C:\projects\example\.agents\skills'
bb plugin run skill-switchboard list --thread <thread-id>
```

Use the same scope arguments with `enable` and `disable`.
