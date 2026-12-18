---
name: skill-switchboard
description: Manage skill installations and thread availability in BB Skills Manager, and review recorded skill loads in Skill usage.
---

Open **Skills Manager** in the BB sidebar to filter by author and skill name. Choose **Global**, **Project**, **Skills folder** or **Thread & children**.

In **Skills Manager**, choose **Skill usage** to see the last completed scan and its timestamp. Choose **Refresh** to scan recorded skill loads across up to 200 threads. If the refresh fails, the previous results remain visible and you can retry. Choose **Back to skills** to return to your previous location and filters.

In **Project**, choose a BB project to inspect its project-scoped skills by name, author and installation path. For local projects, choose the project or browse to its directory to manage the installed copies.

Use `bb plugin run skill-switchboard list` with `--global`, `--project <absolute-directory>`, `--folder <absolute-skills-directory>` or `--thread <thread-id>`. Use the exact name from the list with `enable <name>` or `disable <name>` and the same scope flag.

Use `install <source>` and `update <name>` with `--global` or `--project <absolute-directory>` to start an interactive BB terminal. Use `remove <absolute-installation-path>` with a disk scope to move a single copy to trash. In the sidebar, open **Trash** to restore it or delete it permanently. **BB registry** provides BB's native installer. **Manage** beside an installation path opens editing and reviewed updates.

A disk switch parks or restores the installation. A thread switch on the private BB build applies to the selected thread and its descendants. If an inherited rule blocks a provider from starting, open the thread named in the message and re-enable the skill there.
