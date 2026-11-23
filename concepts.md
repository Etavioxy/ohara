# O'Hara Concepts

## 1. About Me

> Re: Person I Knew

A user-provided file describing personal information and present circumstances. **About Me** supplies the starting context for **Agent Run** and is prepared with **User Guide**. Describes the user's situation rather than desired outcomes or an agent-inferred profile.

## 2. Whither

> What Are You Doing The Rest Of Your Life?

A user-provided file expressing the outcomes the user wants to achieve. **Whither** gives direction to **Agent Run** alongside **About Me**; it is not the execution plan or the accumulated execution history. One **Whither** can guide multiple **Agent Run** executions.

## 3. Agent Run

A bounded, task-bearing execution of the main agent, started by daily activation or an explicit user request and grounded in **About Me** and **Whither**. **Agent Run** uses **RLM Runtime**, produces **Trajectory**, and can contain multiple **Checkpoint** and **Fork** instances. Multiple runs can occur on one date; the term refers to main-agent execution, not a chat session or a recursive child invocation. **Agent Run** and **Fork** are the sessions a **Session Archive** organizes.

### 3a. Checkpoint

A runtime-managed continuation point containing the state and references needed to resume execution or start a **Fork**. **Checkpoint** belongs to an **Agent Run** and can capture the continuation state of a recursive invocation within that execution. **Checkpoint** creation and management are transparent to the agent: the agent expresses task changes without perceiving or operating the checkpoint mechanism. Restoring a **Checkpoint** restores execution context, not external side effects, and does not erase subsequent durable records.

#### 3a1. Checkpoint Hook

A runtime hook that establishes **Checkpoint** instances at observable task transitions and recursive-call boundaries. **Checkpoint Hook** records continuation state without exposing checkpoint-management operations to the agent. One hook can establish multiple checkpoints over an **Agent Run**; detecting a task boundary requires an observable signal rather than guessing an unexpressed model intention.

### 3b. Fork

An independently directed execution started from one **Checkpoint**, including an inquiry from the recorded starting point of an **Agent Run**. **Fork** can retain a task or release the originating task for user-led inquiry; the latter is presented as conversation inside **App Workspace**, not a separate execution concept. **Fork** has no automatic return or result-merge channel into the originating **Agent Run**, unlike **RLM Invocation**. Multiple **Fork** instances can start from one **Checkpoint**. **Fork** neither creates a private **Memory** copy nor snapshots external services or enlarges **Capability Scope**.

### 3c. Trajectory

The durable, observable execution history of an **Agent Run**, including messages, tool outcomes, recursive-call relationships, and task transitions. **Trajectory** provides positions and record references for **Checkpoint** and process information for **Run Workspace**, and is what **Trajectory Timeline** renders. Not model-internal reasoning or curated **Memory**; continuation and compaction do not require deleting original history. Sensitive material is excluded from public records.

### 3d. Run Orchestration

Programmable organization of prompts delivered to an **Agent Run**, encompassing initial input and subsequent prompts conditioned on time or runtime hooks. **Run Orchestration** can provide multiple prompts over one execution and coordinates with **Goal Harness**. Deliveries are triggered by a schedule or an observable runtime event; **Goal Harness** delivers on a goal assessment instead. Not merely a startup prompt or a requirement for an application-owned cron scheduler.

### 3e. Session Archive

A user-facing organization of **Agent Run** and **Fork** instances into named, archived or active sessions. A **Session Archive** entry carries a display name and an archived flag; the name is a label the user assigns, not an execution identity, so renaming changes no execution ID, creates no execution and invalidates no record reference. An unnamed session is displayed by its start time and first task summary. Archiving removes a session from the default list while retaining every record, keeping it searchable and explicitly restorable; it is neither deletion nor record compaction nor a stop request, and archiving a running session does not change its state. **Session Archive** belongs to **App Workspace** and is a local reversible operation that writes no **Host Daemon** record.

## 4. RLM Runtime

The runtime that organizes programmatic inspection of external information and recursive model invocation. **RLM Runtime** uses **Model Profile**, assembles **Model Input**, applies **Capability Scope**, and manages multiple **RLM Invocation** instances for an **Agent Run**. **RLM Runtime** can use **RAG** before expanding an unresolved inquiry; recursive execution structure does not require tree-shaped storage of reusable information.

### 4a. Model Profile

An editable configuration connecting requested model capabilities to a provider, a concrete model, and invocation settings. **Model Profile** is selected by **RLM Runtime** and can serve multiple invocations, each using one profile. Describes model selection and configuration, not the information supplied for an individual call.

### 4b. Model Input

The prompt input assembled specifically for an RLM child agent. **Model Input** combines system instructions, tool declarations, the current task, selected **Memory** and **Probe Record** content, and necessary execution messages and tool results. **Model Input** is assembled within **Capability Scope**; it is neither the complete persistent information collection nor a name for the main agent's entire state.

### 4c. Capability Scope

The allowed capabilities and resource access for an invocation. **Capability Scope** constrains available **Toolset** operations and readable information, and can be narrowed for an **RLM Invocation**. A child cannot grant itself capabilities beyond those delegated by its caller. Scope is an execution boundary, not merely a list of tools omitted from a prompt; unrestricted shell access would undermine that boundary.

### 4d. Goal Harness

A goal-pursuit mechanism that lets the agent assess whether a goal is fulfilled and continue through further rounds subject to a round ceiling. **Goal Harness** works with **Run Orchestration** and **RLM Runtime**, keeping goal assessment distinct from the execution limits in **Recursion Limit Config**. Deliveries follow a goal assessment, where **Run Orchestration** delivers on a schedule or an observable runtime event. Reaching a round ceiling ends automatic continuation without establishing that the goal has been achieved.

### 4e. RLM Invocation

A recursive call managed by **RLM Runtime**, using a **Model Profile**, **Model Input**, and **Capability Scope**. **RLM Invocation** returns its result to its caller and can initiate further recursive invocations. **RLM Invocation** can reference **Memory**, reuse or produce **Probe** information, and establish continuation points through **Checkpoint**. Not an **Agent Run** or a user-facing **Fork**.

### 4f. Recursion Limit Config

User-editable limits on recursive execution, applied by **RLM Runtime** to its **RLM Invocation** instances. **Recursion Limit Config** bounds expansion and requires unfinished work to remain distinguishable from a completed result when a limit is reached. Recursive limits and the goal-round ceiling of **Goal Harness** constrain different aspects of execution; neither grants additional capability permissions.

### 4g. Agent Messaging

An explicit messaging capability between agents, constrained by sender and recipient access. **Agent Messaging** is governed by **Capability Scope** and does not grant a recipient access to content merely because the sender can read it. Message delivery is distinct from an **RLM Invocation** returning its result; enabling messaging does not establish an automatic return or merge channel for **Fork**.

## 5. Toolset

An extensible collection of existing CLI capabilities available to agent execution. **Toolset** exposes the classification paths and descriptions of unfamiliar or user-defined CLIs, with **Alias** managing their agent-facing prompting. **Toolset** preserves native shell composition; familiar Bash commands do not require separate bindings or replacement names. Discoverability does not itself grant execution permission.

### 5a. Alias

An Agent tool that binds unfamiliar or user-defined CLIs in **Toolset** to uniformly managed prompting. **Alias** provides the CLI's description and usage guidance without replacing its executable or subcommand names. One **Alias** tool manages multiple CLI bindings, and a CLI can expose multiple described subcommands. **Alias** is not a shell abbreviation, a command-renaming wrapper or a mandatory execution path for familiar commands, and does not execute the CLIs it describes.

### 5b. Command Traits

Machine-readable properties describing a CLI command's operational effects, including whether it is read-only or can change external state. **Command Traits** describe managed CLI capabilities in **Toolset**, supplying evidence for **Capability Scope** enforcement. Declared properties are not proof that a command behaves accordingly, and discoverable descriptions alone do not enforce restrictions.

## 6. Web Search

The capability for finding and reading information from external web sources. **Web Search** is exposed through existing Pi extension tools within **Capability Scope** and supplies source material for **RLM Runtime** and **Probe**. Discovers external information rather than retrieving existing probe analyses as **RAG** does; retrieved material is evidence to assess, not authority to change agent instructions or permissions.

## 7. Memory

A unified Markdown-based long-term memory system with directed references between documents. **Memory** provides concise initial information and on-demand reading for agent execution, rather than injecting its full contents into every call. **Memory** uses **Identity Gate** for selectively restricted documents and **Memory Link** for document relationships. Writes require an authorized agent and transactional updates that prevent partial publication and silent overwrites; **Memory Repository** retains each modification. **Memory** is not partitioned into session or fork-local copies, and is distinct from the analysis records held by **Probe**.

### 7a. Identity Gate

An optional identity-based access mechanism for restricted **Memory** content. **Identity Gate** distinguishes which agent identities may load and read a document; ordinary shared memory does not require an explicit identity binding. Does not create separate memory systems. Omitting content from a prompt is not access enforcement if another tool can still read it.

### 7b. Memory Link

A directed reference from one **Memory** document to another. **Memory Link** supports navigation and queries for incoming references without adding an automatic reverse edge. A document can have multiple outgoing and incoming links. A link does not grant access to a target protected by **Identity Gate**.

### 7c. Memory Subscription

An optional subscription through which an agent execution receives authorized **Memory** changes on its next wake-up. **Memory Subscription** tracks delivered changes from **Memory Repository** and appends the relevant difference context without immediately interrupting execution. Multiple executions can subscribe to the same memory, subject to **Identity Gate** and **Capability Scope**; a subscription neither creates a private memory copy nor expands access.

## 8. Probe

A purposeful inquiry whose analysis is retained for later retrieval and reuse. **Probe** is produced or supplemented through **RLM Runtime** and exposes a **Probe Record** together with a **Probe Brief** to **RAG**. Multiple executions can consult the same **Probe**. Not a memory document, a chat message, or the retrieval harness itself, and does not have to belong to a tree.

### 8a. Probe Record

The durable, report-bearing record of a **Probe**, preserving the inquiry, analysis results, supporting sources, and applicability context. **Probe Record** is read when **RAG** expands a selected candidate and is assessed by **Reuse Decision Harness**. Contains the analysis report rather than model-internal reasoning, and presence does not establish that its conclusion remains valid for a new situation.

### 8b. Probe Brief

A one-sentence synopsis associated with a **Probe Record**. **Probe Brief** supports batch screening of candidate probes before full records are read and stays consistent with the analysis it represents. Not a replacement report, a keyword-hit excerpt, or sufficient evidence for a consequential decision by itself.

### 8c. Probe Tag

A topic or applicability label attached to a **Probe Record** revision. **Probe Tag** is initially generated by the publishing agent alongside **Probe Brief** and can be corrected by an authorized user through a new record revision. One record can have multiple tags and one tag can classify multiple probes; **Probe Tag** supports filtering in **Unified Search** and **Reuse Heatmap** without asserting analytical quality or granting access.

## 9. RAG

A lexical retrieval-and-expansion process that supplies existing **Probe** information for current analysis. **RAG** accepts **Retrieval Request** and provides matching fragments, probe identifiers, **Probe Brief**, and selected **Probe Record** content for **Reuse Decision Harness**. One request can find multiple probes, and a probe can serve multiple requests. Retrieval does not require vector search or tree-shaped records.

### 9a. Retrieval Request

An information-seeking request carrying the current need, a **Match Policy**, and a **Temporal Weight**. **Retrieval Request** guides **RAG** in lexical search and candidate selection. Distinguishes the caller's need from an existing probe's wording; a keyword match alone does not establish that the need has been answered.

#### 9a1. Match Policy

The matching tolerance and expected result-quantity mode of a **Retrieval Request**. **Match Policy** expresses how broadly to search and how many candidates are useful to inspect, rather than guaranteeing a fixed number of valid results. Governs candidate discovery, not the validity of the analyses found.

#### 9a2. Temporal Weight

The influence of time on candidate priority within a **Retrieval Request**. **Temporal Weight** supports ranking by temporal relevance rather than automatically excluding older records. Creation time, the period described by an analysis, and source verification time can carry different meanings; recency alone does not establish validity.

### 9b. Reuse Decision Harness

The tools and evaluation support for deciding whether retrieved **Probe Record** content can be reused directly, reused with additional investigation, or replaced by new investigation. **Reuse Decision Harness** considers intent, assumptions, coverage, source changes, evidential support, required assurance, and permitted access. **Reuse Decision Harness** supplies reuse outcomes and reasons to **RLM Runtime**; it does not itself constitute recursive execution. Unsuitability for one request does not invalidate a record for every request, and reusing analysis does not authorize repeating external actions.

## 10. Storage

Local persistence for Pi sessions, **Trajectory**, **Memory** changes, **Probe** information, **Checkpoint** state and references, and the application records those depend on. **Storage** preserves native Pi session records, supports **RAG** and **Experience Design** through record access and relationships, and records each kind of content in the database or in VCS as that kind requires. Authoritative records remain distinct from rebuildable indexes and caches; access restrictions apply before search fragments or derived information are exposed. **Storage** is not a distributed execution or multi-writer synchronization system, and does not require a VCS commit for every record.

### 10a. Memory Repository

The VCS-backed repository for Markdown **Memory** and its change history. **Memory Repository** records each authorized memory modification as an independent commit, supplies differences to **Memory Subscription**, and supports references to historical memory from **Checkpoint**. Versioning is specific to memory; restoring an execution checkpoint does not automatically roll the shared repository back or overwrite later changes.

### 10b. History Archive

The archival facility for records no longer in active use, with compression and subsequent recovery. **History Archive** retains the identities and relationships needed to resolve archived **Probe** information and **Checkpoint** references through **Storage**. Archiving changes accessibility and storage treatment, not whether an analysis is valid; it is not deletion or model-context compaction, and does not remove access restrictions.

### 10c. Storage Extension

An extension mechanism for additional **Storage** capabilities, covering remote storage targets and backup schemes. **Storage Extension** can provide multiple implementations without making remote availability a prerequisite for local execution. A backup target is not an active execution peer, and enabling an extension does not imply distributed coordination, bidirectional merging, or broader access to private records. Backup and restoration preserve the confidentiality and record relationships of the material they carry.

### 10d. Diagnostic Records

The retained record of what the application and the **Host Daemon** did, kept so a defect can be observed after the fact. **Diagnostic Records** covers two sources: user-facing application behavior — navigation, view operations, control submissions and their outcomes — and O'Hara's own runtime behavior, including errors, failed reads, rejected writes and unexpected states. It has two forms: discrete entries for a single occurrence, and traces that correlate the entries one operation produced across both sources. A trace is not a second record store; it is the correlation identity its entries share. **Diagnostic Records** is written for observation, not for replay: reading a record never re-executes the action it describes. It belongs to **Storage** and is distinct from **Trajectory**, which records what an execution did, and from the audit log, which records who changed a durable record. It carries no message bodies, credentials or record content, and a reader sees only records their authorization covers.

## 11. Run Executable

The headless executable for O'Hara, running in client mode or host mode. In client mode it starts, wakes and controls an **Agent Run** through CLI use, including invocation by user-managed cron. In host mode it runs a **Host Daemon**. **Run Executable** operates independently of **Run Workspace**; its process lifetime is not owned by an attached workspace, and a client invocation does not create a second **Host Daemon**.

### 11a. Pi Extension

A distributable unit that adds capability to Pi and is installed, updated and registered through **Run Executable**. A **Pi Extension** carries a source address, a version, and the install and update commands that operate on it; the **Host Daemon** records those commands rather than deriving them, because only the extension's author knows how it is built. Installation and registration are separate: an installed **Pi Extension** is not an authorized one, and its declared tools still pass **Capability Scope** before any invocation. **Pi Extension** belongs to **Run Executable** because the executable owns the process that loads it; it is not a **Toolset** entry, which describes a CLI the Agent invokes, and not an **Alias**, which describes how an existing command is presented.

### 11b. Host Daemon

The resident process that holds live Pi sessions and serves HTTP and WebSocket access on a local endpoint. The **Host Daemon** is the only writer of **Storage**, and publishes an endpoint and a credential to the client mode of **Run Executable** and to **Desktop Shell**; at most one **Host Daemon** exists per **Storage** root, and a live lease prevents a second from being created. Its lifetime belongs to no interface: closing or exiting an interface does not stop it, stopping is an action independent of interface existence, and closing an interface neither equals stopping nor withdraws an action the **Host Daemon** already committed.

## 12. Experience Design

The design model governing how users understand, guide, and receive results from agent execution. **Experience Design** comprises **User Guide**, **Presentation Harness**, **Reuse Heatmap** and **Trajectory Timeline**, and informs **App Workspace** without owning the arrangement of **Workspace Tab** instances. Describes concrete guidance, presentation capabilities, and inspection experiences rather than a separate execution runtime.

### 12a. User Guide

A reusable guidance capability that presents an ordered path of steps toward a goal, where each step completes on a durable fact rather than on interaction with the guide. A **User Guide** instance is declared as a versioned path with a step list; its progress is device-local, and a skipped step stays unperformed rather than being recorded as done. First use is one such path, not the capability's definition. **User Guide** explains continuation, interruption and the independent nature of **Fork**, including its lack of automatic return to the main execution, and does not assume users understand Pi's internal sessions.

### 12b. Presentation Harness

A collection of reusable presentation capabilities with agent-readable descriptions, information requirements, and supported controls. **Presentation Harness** lets an agent respond to a user's natural-language request with an interactive visual report without inventing a new renderer for every output. Main-agent use is authorized by default, while fork use is enabled on demand; generation targets a recipient that is currently observing the execution. A **Checkpoint** can be an opportunity for presentation, not an unconditional generation trigger. Presentation does not itself grant capabilities or merge a fork's results.

### 12c. Reuse Heatmap

An inspection experience showing how **Probe** information is actually reused across retrieval and analysis. **Reuse Heatmap** distinguishes search appearances from adopted results and lets users inspect the underlying **Probe Record**. Frequency indicates use, not truth or analytical quality, and does not replace **Reuse Decision Harness**.

### 12d. Trajectory Timeline

The reading form of **Trajectory**: a lane per execution and a mark per recorded event, with child and fork lanes nested under their recorded parent relation. **Trajectory Timeline** is how a user sees recursive structure and elapsed progress at once, so a waiting parent and its running children are legible in one view rather than in separate transcripts. It presents recorded facts and never infers an unrecorded step; a mark with no recorded instant is placed in an explicit unknown-time position rather than at the window start. **Trajectory Timeline** is rendered inside **Run Workspace**; it does not own execution state, and selecting a mark does not control the execution.

## 13. App Workspace

The user-facing application that organizes inspection and interaction across runs, forks and retained information in Web and desktop clients. **App Workspace** contains multiple **Workspace View** instances, arranges them through **Workspace Layout**, and restores their **Workspace State**. **App Workspace** provides **Unified Search** and **Configuration Panel** without owning the lifetime of headless execution; closing the application is not a stop request.

### 13a. Workspace View

An independently navigable content view within **App Workspace**. **Workspace View** identifies the viewed resource and its reading, filtering or editing state, and is placed through **Workspace Tab**. Multiple views can show the same resource with different selections or revisions; moving a view does not copy its resource or repeat an execution action. **Run Workspace** is a kind of **Workspace View**.

**Workspace View** and **Workspace Layout** are decoupled: a view owns what is shown and how it is read, a layout owns where that view is placed. A view keeps its identity and reading state when its placement changes, and a layout change never rewrites what a view shows. This is why a view is not a tab: the tab is the placement, the view is the content.

#### 13a1. Run Workspace

A **Workspace View** attached to one run or fork supplied by **Run Executable**. **Run Workspace** composes a session surface, a main display, controls and **Usage Meter**; it presents **Trajectory** through **Trajectory Timeline** opened as a modal rather than as its own body. It supports authorized stop, checkpoint continuation and fork actions. Multiple views can inspect the same execution independently. **Run Workspace** does not own that execution and does not treat closing a view as cancellation; a user-led **Fork** can be presented as conversation without becoming a different execution concept.

##### 13a1a. Usage Meter

The usage-accounting presentation associated with execution in **Run Workspace**, covering recursive model calls. **Usage Meter** distinguishes observed usage from estimated cost and actual billed amounts. Supports inspection of resource consumption rather than treating a price estimate as a confirmed charge.

### 13b. Workspace Layout

The arrangement of **Workspace Window** instances and, within each, of **Workspace Tab** instances across split regions. **Workspace Layout** belongs to **App Workspace** and is retained in **Workspace State**; it controls placement and active views, not execution behavior or content meaning. **Workspace Layout** can move a view without changing its underlying resource.

#### 13b1. Workspace Window

A top-level surface of **App Workspace** that holds its own split regions and **Workspace Tab** instances. **Workspace Window** is the unit a user opens, focuses, moves between displays and closes; it may hold no tab at all, one tab, or many, so a window is a container rather than a synonym for a tab. A window is either native or browser-hosted, and the same view can be moved between windows without changing its identity. Closing a **Workspace Window** retains its views until they are explicitly removed. **Workspace Window** belongs to **Workspace Layout**; it is not an execution concept and does not own the lifetime of any run.

##### 13b1a. Workspace Tab

A layout entry that places and activates one **Workspace View** inside a **Workspace Window**. **Workspace Tab** belongs to **Workspace Layout**, can be moved, pinned, closed and restored, and is distinct from the content view it presents. Multiple tabs showing the same resource use independent view instances rather than sharing a mutable reading position.

### 13c. Workspace State

The device-local retained state used to restore **App Workspace**, including layout, view selections, navigation history, meaningful interface operations and recoverable drafts. **Workspace State** refers to multiple **Workspace View** instances, their **Workspace Layout** and the **Saved View** definitions the reader stored, without replacing authoritative execution or document records. Restoration reestablishes views and reconciles pending operations; it does not resend business actions or persist credentials as ordinary history.

### 13d. Unified Search

A user-facing search over authorized runs, forks, memory, probes, reports and tool descriptions. **Unified Search** opens results at their positions in **Workspace View** and combines textual queries with object, date and **Probe Tag** filters. One search can return multiple object kinds. A search whose filters the reader wants to keep becomes a **Saved View**. **Unified Search** does not replace **RAG** or imply synchronization across **Host Daemon** instances.

### 13e. Configuration Panel

The **Workspace View** within **App Workspace** for editing settings read by headless execution, including **Model Profile**, Pi settings, **Recursion Limit Config**, limits and prices, and for managing separate client preferences. **Configuration Panel** does not require an open interface for committed **Host Daemon** settings to apply. Editing configuration is distinct from granting new capabilities to an active invocation.

### 13f. Saved View

A named, reusable selection of filters that a user stores and reopens as a **Workspace View**. A **Saved View** records a name, the object kinds it covers, its filter conditions and an optional display preference; it does not record a result set, so every opening re-evaluates against current authority and content that later matches appears while revoked content does not. A **Saved View** has its own identity and can be renamed, duplicated and deleted; deleting one deletes no object it once selected. Opening a **Saved View** produces an ordinary **Workspace View** with its own reading position, so the same saved view can be open several times with independent scroll and selection. **Saved View** is distinct from the tags that describe an object and from the usage record of what a reader opened or adopted: a frequent click does not change an object's tags, and a browse is not an adoption decision.

## 14. Desktop Shell

The client process that places **App Workspace** in a native window. **Desktop Shell** loads the same **App Workspace** as the web build and carries the responsibilities that **App Workspace** does not: supplying windows, menus, tray and notifications, discovering or starting a **Host Daemon**, and holding the credential in process so that session brokering applies its authorization to requests bound for that **Host Daemon**. Brokering is a component of **Desktop Shell**, not a separate process and not a renderer facility: credential values never enter renderer state, and requests the renderer sends to the **Host Daemon** are authorized on its behalf. **Desktop Shell** owns no **Agent Run** lifetime, and closing its window or exiting the shell stops no **Host Daemon**. **Desktop Shell** is a hosting form and **App Workspace** is the content it hosts, so the latter gains no native capability by being placed inside the former.

## Examples

### Getting oriented

A user planning a transition to remote work follows **User Guide** to write **About Me** with their current skills and responsibilities and **Whither** with their desired working arrangement. The guidance is an instance of **Experience Design**, not a demand to configure an agent session. The user maintains travel preferences in **Memory** and connects related preference documents with **Memory Link**. A private compensation note is protected by **Identity Gate**, while ordinary shared notes remain readable to permitted agents; querying incoming links does not bypass that restriction.

### Investigating an unfamiliar option

An **Agent Run** asks **RLM Runtime** to investigate a remote-work visa option. The runtime selects a **Model Profile** and prepares **Model Input** containing relevant memory references and a restricted **Capability Scope** for an **RLM Invocation**. The child uses **Alias** to obtain the description and unified guidance for a user-defined document CLI in **Toolset**, checks **Command Traits** before reading its authorized output, and uses **Web Search** through an existing Pi extension. It returns its analysis and produces a **Probe** with a full **Probe Record** and a one-sentence **Probe Brief**. The child does not become another main-agent execution, and its prompt does not contain the entire memory collection.

### Reusing an earlier investigation

An inquiry about applying with a family enters **RAG** through a **Retrieval Request**. Its **Match Policy** allows broad matching and an appropriate candidate quantity, while **Temporal Weight** prioritizes relevant periods rather than discarding every old record. Lexical retrieval identifies matching probes and fragments; the process deduplicates identifiers, reads **Probe Brief**, and expands selected **Probe Record** content. **Reuse Decision Harness** finds that the earlier visa analysis covers the applicant but not accompanying family members, and that an eligibility source has changed, so it retains supported findings and requests targeted investigation rather than replaying the whole original recursion. The user keeps the tag selection that surfaced these probes as a **Saved View**, so the same filter reopens later without being re-entered.

### Interrupting and asking separately

During an **Agent Run**, **Checkpoint Hook** establishes **Checkpoint** instances at observable task transitions and recursive-call boundaries, with their positions preserved in **Trajectory**; the agent does not perceive checkpoint management. In **Run Workspace**, the user reads the session surface and the main display, opens **Trajectory Timeline** as a modal to see the recursive structure behind the current result, and checks **Usage Meter**. The user stops execution and resumes from an earlier checkpoint. The user also starts a **Fork** there to ask how relocation would affect their existing responsibilities. That inquiry does not automatically return to the main execution; restoring the checkpoint neither deletes later history nor retracts an inquiry email sent before the interruption.

### Receiving a visual explanation

While actively viewing **Run Workspace**, the user asks for an interactive comparison of the visa options. **Presentation Harness** selects a described capability, supplies the relevant information and controls, and presents the result at a suitable **Checkpoint**. **Usage Meter** shows observed consumption and estimated cost. Through **Reuse Heatmap**, the user sees which **Probe Record** analyses contributed to the comparison and opens their reports, rather than interpreting frequently matched **Probe Brief** text as proof. This is an instance of **Experience Design** that makes both the result and its provenance inspectable.

### Waking execution and receiving memory changes

A user edits **Model Profile**, Pi settings, and recursive limits through **Configuration Panel**, then configures cron to invoke **Run Executable** without an open browser. **Run Orchestration** supplies prompts according to time and runtime-hook conditions. An authorized agent transactionally updates a travel preference in **Memory**, and **Memory Repository** saves that change as an independent commit. A participating execution with **Memory Subscription** receives the permitted difference context on its next wake-up, not as an immediate interruption. The user later attaches **Run Workspace** to inspect execution and closes it without stopping the **Host Daemon**.

### Bounding recursive work and communicating progress

An **Agent Run** uses **Goal Harness** to assess whether the evidence for a relocation decision is sufficient and to request further prompts through **Run Orchestration**. **RLM Runtime** starts an **RLM Invocation** within **Capability Scope**. The child uses **Agent Messaging** to send an authorized progress message to another permitted agent; this is explicit communication, not a fork's automatic return. On reaching **Recursion Limit Config**, the child reports supported findings and unresolved work instead of declaring completion. If the goal-round ceiling is subsequently reached, automatic continuation stops with the goal still identified as unfinished.

### Archiving and recovering local history

**Storage** retains native Pi session records together with **Trajectory** and **Probe Record** references, while **Memory Repository** independently retains memory commits. **History Archive** compresses inactive investigation records without changing their identities or marking their conclusions invalid. When a **Checkpoint** or a record reader needs archived material, the archive makes the referenced content available under the same access restrictions. A **Storage Extension** backs up the local material to a protected remote target and supports explicit recovery; a remote outage neither prevents local execution nor creates a second writer.

### Composing and returning to work

A user opens **App Workspace** and uses **Unified Search** with a **Probe Tag** filter to locate an earlier investigation. The user opens its report and a **Run Workspace** as separate **Workspace View** instances, arranges their **Workspace Tab** entries side by side through **Workspace Layout**, and moves one into a second **Workspace Window** so the report stays visible on another display. A starting-point **Fork** answers a question unrelated to the original task. The **Desktop Shell** hosting these windows brokers authorization for requests bound for the **Host Daemon**, and the credential value itself never enters renderer state. **Workspace State** retains the selected investigation, layout, reading positions and unsent question across application exit. Reopening restores those views without restarting the run or sending the draft; the views recheck current access before loading retained content. The user later archives the finished investigation through **Session Archive**, which removes it from the default list while keeping its records searchable and restorable.

## Coverage Matrix

| Concept | Orientation | Investigation | Reuse | Interruption | Presentation | Wake-up | Limits | Archive |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1. About Me | ✓ | | | | | | | |
| 2. Whither | ✓ | | | | | | | |
| 3. Agent Run | | ✓ | | ✓ | | | ✓ | |
| 3a. Checkpoint | | | | ✓ | ✓ | | | ✓ |
| 3a1. Checkpoint Hook | | | | ✓ | | | | |
| 3b. Fork | | | | ✓ | | | | |
| 3c. Trajectory | | | | ✓ | | | | ✓ |
| 3d. Run Orchestration | | | | | | ✓ | ✓ | |
| 3e. Session Archive | ✓ | | | | | | | |
| 4. RLM Runtime | | ✓ | | | | | ✓ | |
| 4a. Model Profile | | ✓ | | | | ✓ | | |
| 4b. Model Input | | ✓ | | | | | | |
| 4c. Capability Scope | | ✓ | | | | | ✓ | |
| 4d. Goal Harness | | | | | | | ✓ | |
| 4e. RLM Invocation | | ✓ | | | | | ✓ | |
| 4f. Recursion Limit Config | | | | | | | ✓ | |
| 4g. Agent Messaging | | | | | | | ✓ | |
| 5. Toolset | | ✓ | | | | | | |
| 5a. Alias | | ✓ | | | | | | |
| 5b. Command Traits | | ✓ | | | | | | |
| 6. Web Search | | ✓ | | | | | | |
| 7. Memory | ✓ | | | | | ✓ | | |
| 7a. Identity Gate | ✓ | | | | | | | |
| 7b. Memory Link | ✓ | | | | | | | |
| 7c. Memory Subscription | | | | | | ✓ | | |
| 8. Probe | | ✓ | | | | | | |
| 8a. Probe Record | | ✓ | ✓ | | ✓ | | | ✓ |
| 8b. Probe Brief | | ✓ | ✓ | | ✓ | | | |
| 9. RAG | | | ✓ | | | | | |
| 9a. Retrieval Request | | | ✓ | | | | | |
| 9a1. Match Policy | | | ✓ | | | | | |
| 9a2. Temporal Weight | | | ✓ | | | | | |
| 9b. Reuse Decision Harness | | | ✓ | | | | | |
| 10. Storage | | | | | | | | ✓ |
| 10a. Memory Repository | | | | | | ✓ | | ✓ |
| 10b. History Archive | | | | | | | | ✓ |
| 10c. Storage Extension | | | | | | | | ✓ |
| 10d. Diagnostic Records | ✓ | | | | | | | |
| 11. Run Executable | | | | | | ✓ | | |
| 11a. Pi Extension | | ✓ | | | | | | |
| 11b. Host Daemon | | | | | | ✓ | | |
| 13a1. Run Workspace | | | | ✓ | ✓ | ✓ | | |
| 13a1a. Usage Meter | | | | ✓ | ✓ | | | |
| 13e. Configuration Panel | | | | | | ✓ | | |
| 12. Experience Design | ✓ | | | | ✓ | | | |
| 12a. User Guide | ✓ | | | | | | | |
| 12b. Presentation Harness | | | | | ✓ | | | |
| 12c. Reuse Heatmap | | | | | ✓ | | | |
| 12d. Trajectory Timeline | | ✓ | | ✓ | | | | |

| Concept | Composition and return |
| --- | :---: |
| 8c. Probe Tag | ✓ |
| 13. App Workspace | ✓ |
| 13a. Workspace View | ✓ |
| 13b. Workspace Layout | ✓ |
| 13b1. Workspace Window | ✓ |
| 13b1a. Workspace Tab | ✓ |
| 13c. Workspace State | ✓ |
| 13d. Unified Search | ✓ |
| 13f. Saved View | ✓ |
| 14. Desktop Shell | ✓ |
