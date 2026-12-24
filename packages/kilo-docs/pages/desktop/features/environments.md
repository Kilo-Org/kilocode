---
title: "Conda Environments"
description: "Create, import, and manage conda environments and their packages from Kilo Desktop."
---

# Conda environments

Manage conda environments and their packages from within the app, so you can set up the Python environment your work needs without dropping to a separate terminal. You'll find **Conda Environments** in [Settings](/docs/desktop/settings/general#conda-environments).

{% callout type="info" %}
Conda environments require a [Kilo account](/docs/desktop/settings/general#account). Sign in to create and manage them.

If you're signed out when the agent tries to use conda, the chat asks you to sign in (*Enable use of secure & governed Anaconda packages for Python environments?*). Select **Sign in** and the agent continues, or **Not now** to turn off the agent's conda tools until you sign in or restart the app. Other features still ask on their own.
{% /callout %}

While the conda backend starts up, the page shows *Starting the conda backend*. If loading fails, a **Try again** button appears.

## Why conda?

Scientific computing, machine learning, and AI work depends on more than Python packages. Libraries like NumPy, PyTorch, and TensorFlow rely on compiled code and native libraries — such as CUDA for GPUs, BLAS or MKL for linear algebra, and C, C++, and Fortran runtimes — that Python-only tools aren't designed to manage. Conda manages the full stack:

- **Beyond Python** — install native libraries, GPU toolkits, compilers, and packages for other languages such as R, alongside your Python packages. Conda manages the Python version itself, too.
- **Prebuilt binaries** — many packages arrive precompiled for Windows, macOS, and Linux, reducing the need to build from source. Availability varies by platform.
- **Compatible dependencies** — conda's solver resolves package requirements together, though a successful solve doesn't guarantee every workload will run.
- **Isolation** — each conda environment keeps its own packages, so projects can use different versions of Python, PyTorch, or CUDA.
- **Reproducibility** — share an `environment.yml` to recreate an environment's requirements on another machine. It's not an exact cross-platform lockfile; exporting requires a separate conda workflow.

To learn more, see [12 reasons to choose conda](https://www.anaconda.com/blog/12-reasons-to-choose-conda).

## Conda concepts

New to conda? Learn more about fundamental conda concepts in the official Anaconda documentation:

- **[Environment](https://www.anaconda.com/docs/getting-started/concepts/what-is-an-environment)** — an isolated set of packages (and a Python version) for a project.
- **[Package](https://www.anaconda.com/docs/getting-started/concepts/what-is-a-package)** — an installable library or tool.
- **[Channel](https://www.anaconda.com/docs/getting-started/concepts/what-is-a-channel)** — where packages are downloaded from.
- **[environment.yml](https://www.anaconda.com/docs/getting-started/working-with-conda/environments#sharing-an-environment)** — a file that describes an environment so it can be recreated or shared.

## Use a conda environment in your work

Managing a conda environment here doesn't automatically activate it — there's no activate switch in the app. Ask the agent to help configure a project environment for your work.

Notebooks discover supported project environments when they start. An `environment.yml` in the workspace can define one, but other project files may take precedence, and already-running notebooks don't automatically switch. See [Notebooks](/docs/desktop/features/notebooks) for environment setup.

## Working with the agent

The agent can create environments and install, update, or remove packages for you. Managed conda requests ask for approval and name the environment being changed; a clone shows both **Clone from** and **New environment**. They list requested channels, or indicate that configured channels will be used. These tools reject packages from local files and URL or local-path channels; that restriction doesn't cover shell commands. When you're signed in, the agent prefers Anaconda's channels (`defaults` or your organization's channels) and uses `conda-forge` only when a package isn't available there.

The agent can also add or remove conda channels for you, but only named channels (such as `defaults` or `conda-forge`). Because a channel change affects every later install, Kilo Desktop asks you each time: **Allow adding a conda channel?** or **Allow removing a conda channel?**, with the channel listed under **Channels**. Choose **Allow once** or **Reject** — there's no **Always allow** for channel changes. A warning appears when the channel isn't `main`, `defaults`, or `conda-forge`, and when a new channel would take priority over all your existing ones. Approved changes update your user conda settings (`~/.condarc`). If no channels are configured and you haven't named one, the agent asks whether to use Anaconda's `defaults` channel before it continues. It doesn't pick a channel on its own.

## If installs fail

Conda needs at least one channel to install from. An empty selection in the **Channels** control can fall back to your configured channels. If none are configured or supplied, the install fails with *No conda channels are configured, so there is nothing to install from.* Select a channel, ask the agent to use Anaconda's `defaults` channel, or add one to your conda settings.

If your organization's package policy blocks a package, Kilo Desktop says so instead of reporting a generic failure. It lists each blocked package and version, the policy and organization, and the reason the policy gives. Choose a different version or package, or ask your organization's administrator. **Dependency conflict under your organization's policy** means the policy may have removed a package the change depends on.

Some channels need an Anaconda account. If you're signed out, or your account can't use a channel, select **Sign in to Anaconda** in the error and try again. If you're signed in and still refused, your sign-in may have expired or your account may not have access; ask your organization's administrator.

The same explanations appear in the chat when an install the agent runs is blocked, as a card with **Sign in to Anaconda** when signing in would help. The agent doesn't try to get around a policy by switching channels or installing with pip.

Kilo Desktop's bundled conda sets `ssl_verify: truststore` in its `condarc.d` directory so conda trusts the certificates in your operating system's certificate store. Installs therefore work on networks that inspect HTTPS traffic once your organization's certificate is installed there. User-level `ssl_verify` settings in `~/.condarc`, through `CONDARC`, or through `CONDA_SSL_VERIFY` still take precedence over Desktop's default.

{% callout type="warning" %}
Because the bundled conda's `condarc.d` directory ranks above system-wide conda configuration directories (`/etc/conda` on macOS and Linux, `C:\ProgramData\conda` on Windows), Desktop's OS truststore default overrides machine-wide `ssl_verify` settings without notice. For example, it can replace a pinned CA bundle with every root certificate in the operating system's certificate store.
{% /callout %}

To keep a machine-wide `ssl_verify` setting, administrators can mark it final with `#!final`, for example:

```yaml
ssl_verify: /path/to/ca.pem  #!final
```

Alternatively, configure `ssl_verify` per user in `~/.condarc`, through `CONDARC` (a file named `.condarc`, `condarc`, or ending in `.yml` or `.yaml`), or through `CONDA_SSL_VERIFY`.

## Browse your conda environments

The page lists existing conda environments by **name** and **prefix** (the full path on disk). Search by name or path and sort the list. Named environments have an {% svgIcon src="/docs/img/desktop/ellipsis.svg" /%} actions menu for **Clone** or **Delete**. Deleting an environment is irreversible. Select a row to work with its packages.

## Create a conda environment

Click **New environment**, then select **Create new** to open the Create environment dialog.

On the Create environment page, configure your environment:

- **Location** — where the environment is created.
- **Name** — the environment's name.
- **Python version** — choose a specific version to include Python. **Latest** leaves the Python requirement unspecified; it doesn't guarantee Python will be installed.

As you type, Kilo checks that the name and location are available and that you can write there. **Create environment** stays disabled until the check passes. If an environment already exists at that path, or you don't have permission, the dialog tells you.

Search the packages list (**Search packages**) and check the packages to include. Each package has a version dropdown (defaulting to **latest**), and your choices collect in the **Selected packages** panel. Use the {% svgIcon src="/docs/img/desktop/list-filter.svg" /%} **Channels** control to choose where packages come from (see [Choose a channel](#choose-a-channel)). Select **Create environment** to build it.

## Import from a file

Click **New environment**, then select **Import file**. Navigate to or drop a conda environment file (`.yml` or `.yaml`). Review its packages and sources, optionally set a **Name override**, then select **Import**.

## Work with a conda environment's packages

Selecting an environment opens its detail view. The header shows the environment name, its **Python** version, and the full prefix path. Below it, a table lists every installed package with its **Version**, **Source** (conda or pip), and **Channel**. Search by name and sort by any column.

The table has a checkbox on each package row and in the header; the header checkbox selects all packages currently shown. When you select one or more packages, a bulk action bar shows the selected count with **Update**, **Remove**, and **Clear**. **Update** opens the Update dialog with the selected packages checked, **Remove** asks you to confirm before removing the selected packages, and **Clear** deselects all packages. In the sort-and-filter menu, turn on **Only packages with updates** to show only packages that have an update available.

### Update packages

When updates are detected, select **Update *N* packages** to open the Update dialog. Use the checkboxes to choose packages; searching only hides rows and doesn't change your selection. The **Dependency changes** panel previews the update and flags any **Dependency conflict**. Updates can replace or downgrade dependencies and break existing workloads.

Turn on **Back up before updating** to make a separate clone first. It isn't an automatic rollback; if backup fails, you can cancel or choose **Update anyway**.

On a package's row, use the {% svgIcon src="/docs/img/desktop/ellipsis.svg" /%} menu for **Update…** or **Remove**. Update checks exclude pip packages and may not cover every installed conda package. Removing a package can also remove packages that depend on it.

### Add packages

From an open environment, select **Add packages**. Search for a package and pick a version (defaulting to **latest**). Your choices appear in **Selected packages**; transitive changes appear under **Dependency changes**. Use the {% svgIcon src="/docs/img/desktop/list-filter.svg" /%} **Channels** control to choose package sources (see [Choose a channel](#choose-a-channel)).

Review the **Dependency changes** preview for upgrades, downgrades, additions, removals, or rebuilds. Select **Install *N* packages** when available to apply the changes. A long-running install can be sent to **Run in background** so you can keep working.

## Install packages from a link

Some web pages offer a link that opens Kilo Desktop to install one or more conda packages. Kilo Desktop shows the packages (**Install *N* packages**) and asks where to install them: **Create new environment** or an existing environment. It then opens Create environment or Add packages with the packages selected, so you can review them before installing.

If the link names a channel that isn't in your conda settings, Kilo Desktop asks first (**Channel not configured**). **Install once** uses the channel for this install only; **Add & install** also adds it to your conda channels. Packages can run scripts while they install, so only install from channels you trust.

## Choose a channel

When you select packages, you choose which channels they install from with the {% svgIcon src="/docs/img/desktop/list-filter.svg" /%} **Channels** control. It offers the channels configured in your conda settings, in their configured order, and all of them are selected by default. Anaconda's channels are shown as **Anaconda** (**Main**).

If no channels are configured, it offers:

- **Anaconda** (**Main**) — secure, vetted packages hosted by Anaconda.
- **conda-forge** — community-maintained, open-source.

When more than one selected channel has a package, conda installs it from the channel listed first. Turning a channel off and on again keeps its place. If Kilo Desktop can't read your channels, the dialog says *Couldn't load your conda channels* with **Try again**. Review your sources before installing packages.
