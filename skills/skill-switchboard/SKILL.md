---
name: skill-switchboard
description: Browse and filter installed skills by author in BB, and manage global, directory or inherited thread skill settings.
---

Open **Skill usage** in the BB sidebar to see recorded load events and distinct thread counts across up to 200 threads.

Open **Skill Switchboard** in the BB sidebar to filter by author and skill name. Choose **Global**, **Project**, **Skills folder** or **Thread & children**.

In **Project**, choose a BB project to inspect its project-scoped skills by name, author and installation path. To enable or disable local copies, enter the absolute project directory and select **Open**.

Use `bb plugin run skill-switchboard list` with `--global`, `--project <absolute-directory>`, `--folder <absolute-skills-directory>` or `--thread <thread-id>`. Use the exact name from the list with `enable <name>` or `disable <name>` and the same scope flag.

A disk switch parks or restores the installation. A thread switch on the private BB build applies to the selected thread and its descendants. If an inherited rule blocks a provider from starting, open the thread named in the message and re-enable the skill there.
