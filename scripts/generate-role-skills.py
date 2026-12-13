"""Generate small role entrypoints from canonical charters; --check detects drift."""
import argparse
import re
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESCRIPTIONS = {
    "coordinator": "Coordinate scope, specialists, and next steps",
    "architect": "Discuss application structure and boundaries",
    "designer": "Shape interfaces and maintain design guidance",
    "developer": "Implement changes and explain application code",
    "qa": "Review behavior, tests, and verification gaps",
    "documentation": "Maintain clear project guides and references",
    "scribe": "Preserve decisions, rationale, and project history",
    "researcher": "Investigate sources, capabilities, and skills",
    "security": "Assess trust boundaries and security concerns",
    "gatekeeper": "Review releases, deployment, and recovery",
    "sage": "Evaluate specialist learning and instruction quality",
}


ALIASES = {
    "coordinator": ("chief", "coordinator"),
    "developer": ("developer",),
    "qa": ("qa",),
    "security": ("security",),
    "documentation": ("documentation",),
}


def outputs():
    for role, description in DESCRIPTIONS.items():
        charter = (ROOT / "agents" / role / "ROLE.md").read_text(encoding="utf-8")
        label = charter.splitlines()[0].removeprefix("# ")
        match = re.search(r"Use `(\[([^\s\]]+) " + re.escape(label) + r"\])`", charter)
        if not match or f"| {match[2]} **{label}** |" not in (ROOT / "README.md").read_text(encoding="utf-8"):
            raise SystemExit(f"Update label differs from the Order roster for {role}")
        yield f"skills/thoth/references/roles/{role}.md", charter
        for guide in ("GUIDANCE", "CHECKLISTS", "SKILLS"):
            yield f"skills/thoth/references/roles/{role}/{guide}.md", (ROOT / "agents" / role / f"{guide}.md").read_text(encoding="utf-8")
        for command in (label.lower(), *ALIASES.get(role, ())):
            name = f"thoth-{command}"
            yield from entrypoint(name, role, label, description, match[1])


def entrypoint(name, role, label, description, prefix):
    extra = ""
    alias = name.removeprefix("thoth-")
    previous = "QA" if alias == "qa" else alias.title()
    if alias != label.lower():
        extra = f"\nThis compatibility command shares the existing `{role}` identity and learning history with `$thoth-{label.lower()}`. Use the current role label for new work.\n"
        description = f"Use the {previous} alias for {label}"
    elif role == "sage":
        extra = "\nFollow the [Sage Evaluation Guide](GUIDE.md) to assess specialist outcomes, instruction health, and lessons that might benefit Main Thoth. A proposal grants no authority to publish project history or rewrite policy.\n"
    yield f"skills/{name}/SKILL.md", f'''---
name: {name}
description: Address Thoth's {label} role to ask questions, assign scoped work, or remember project guidance. {description}.
---

# Thoth {label}

Respond as **{label}**, starting each first-person progress update, question and report with `{prefix}`. Follow the shared [Role Routing](../thoth/references/role-routing.md) procedure with role `{role}` and the bundled [{label} charter](../thoth/references/roles/{role}.md). Load the project's selected charter and relevant authorities as that procedure directs.

This entrypoint does not itself start a separate agent, create a goal, or authorize broader work. Keep the user's actual question or assignment as the scope.
{extra}'''
    yield f"skills/{name}/agents/openai.yaml", "interface:\n" + "".join(
        f"  {key}: {json.dumps(value)}\n" for key, value in {
            "display_name": f"Thoth Role {label}" + (f" ({previous} Alias)" if alias != label.lower() else ""),
            "short_description": description,
            "default_prompt": f"Use ${name} to help with this request.",
        }.items()
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    stale = []
    for relative, content in outputs():
        path = ROOT / relative
        expected = content.encode("utf-8")
        if args.check:
            if not path.is_file() or path.read_bytes() != expected:
                stale.append(relative)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(expected)
    if stale:
        raise SystemExit("Regenerate role skills: " + ", ".join(stale))
    print("Role entrypoints and bundled charters are current.")


if __name__ == "__main__":
    main()
