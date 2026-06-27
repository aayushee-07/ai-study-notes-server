
const express = require("express");
const fs = require("fs");
const pdfParse = require("pdf-parse");
const PDFDocument = require("pdfkit");
const path = require("path");
const Note = require("../models/note");
const upload = require("../middleware/uploadMiddleware");
const { protect } = require("../middleware/authMiddleware");
const summaryAI = require("../config/ai");  // single import; original had 3 aliases

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// Utility helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * FIX #2 — Strip markdown code fences then JSON.parse().
 *
 * AI models frequently wrap JSON responses in:
 *   ```json\n{ … }\n```
 * or just:
 *   ```\n{ … }\n```
 *
 * JSON.parse() on that string throws a SyntaxError which the original routes
 * caught as a generic 500. This helper handles all common fence formats.
 *
 * @param {string} raw  Raw string returned by the AI
 * @returns {any}       Parsed JavaScript value
 * @throws  {SyntaxError} if the string is not valid JSON after stripping fences
 */
function safeParseJSON(raw) {
  if (typeof raw !== "string") return raw; // already parsed upstream

  // Remove opening fence:  ```json  or  ```  (with optional whitespace/newline)
  // Remove closing fence:  ```
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();

  return JSON.parse(stripped);
}

/**
 * Stamp aiContent.generatedAt and save the note.
 * Centralises the repeated save + timestamp pattern.
 */
async function saveAIContent(note) {
  note.aiContent.generatedAt = new Date();
  await note.save();
}

// ─────────────────────────────────────────────────────────────────────────────
// PDF Upload
// ─────────────────────────────────────────────────────────────────────────────

router.post(
  "/upload",
  protect,
  upload.single("pdf"),
  async (req, res) => {
    try {
      console.log("Upload route hit");
      console.log("User:", req.user?._id);
      console.log("File:", req.file);

      if (!req.file) {
        return res.status(400).json({
          message: "No PDF file uploaded",
        });
      }

      const dataBuffer = fs.readFileSync(req.file.path);
      const pdfData = await pdfParse(dataBuffer);

      const note = await Note.create({
        title: req.file.originalname,
        subject: "Uploaded PDF",
        pdfFile: req.file.path,
        extractedText: pdfData.text,
        user: req.user._id,
      });

      res.status(201).json({
        message: "PDF uploaded successfully",
        note,
      });
    } catch (error) {
      console.error("UPLOAD ERROR:", error);

      res.status(500).json({
        message: error.message,
      });
    }
  }
);
// ─────────────────────────────────────────────────────────────────────────────
// Summary
// ─────────────────────────────────────────────────────────────────────────────

router.post("/summary/:id", protect, async (req, res) => {
  try {
    const { force = false } = req.body;

    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note)
      return res.status(404).json({ message: "Note not found" });

    const sourceText = note.content || note.extractedText;

    if (!sourceText)
      return res.status(400).json({ message: "No content found" });

    if (note.aiContent?.summary && !force) {
      return res.status(200).json({
        summary: note.aiContent.summary,
        cached: true,
      });
    }

    const raw = await summaryAI(`
You are an expert study assistant.

Create:
1. Short overview
2. Key points
3. Important concepts
4. Exam tips

Return clean markdown.

Notes:
${sourceText}
`);

    note.aiContent.summary = raw;

    await saveAIContent(note);

    note.aiHistory.push({
      type: "summary",
      content: raw,
      createdAt: new Date(),
    });

    await note.save();

    res.status(200).json({
      summary: raw,
      cached: false,
    });
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// Quiz
// ─────────────────────────────────────────────────────────────────────────────

router.post("/quiz/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const sourceText = (note.content || note.extractedText || "")
      .substring(0, 10000);
    if (!sourceText) return res.status(400).json({ message: "No content found" });

    console.log("Quiz Source Length:", sourceText.length);

    console.time("QUIZ_AI");

    const raw = await summaryAI(`
You are an exam question generator.

Generate EXACTLY 10 multiple choice questions.

Rules:
- Return 10 questions, not less.
- Return ONLY valid JSON.
- No markdown.
- No explanation.
- No code fences.

{
  "questions": [
    {
      "question": "Question text",
      "options": [
        "Option A",
        "Option B",
        "Option C",
        "Option D"
      ],
      "answer": "Correct Option"
    }
  ]
}

Generate all 10 questions from:

${sourceText}
`);

    // FIX #2 — safe parse strips fences before JSON.parse
    console.timeEnd("QUIZ_AI");

    const parsed = safeParseJSON(raw);
    const questions = parsed.questions || parsed; // handle both shapes

    // FIX #1 — write to aiContent.quiz, not note.quiz
    note.aiContent.quiz = questions;
    await saveAIContent(note);

    note.aiHistory.push({
      type: "quiz",
      content: questions,
      createdAt: new Date(),
    });

    await note.save();

    // Response key stays "quiz" — matches frontend aiService
    res.status(200).json({ quiz: questions });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

//regnrate quiz//

router.post("/quiz/regenerate/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({
        message: "Note not found",
      });
    }

    const sourceText = (
      note.content ||
      note.extractedText ||
      ""
    ).substring(0, 10000);

    if (!sourceText.trim()) {
      return res.status(400).json({
        message: "No content found",
      });
    }

    console.log(
      "QUIZ REGENERATE ROUTE HIT"
    );

    const raw = await summaryAI(`
You are an exam question generator.

Generate 10 COMPLETELY NEW multiple choice questions.

IMPORTANT:
- Do not repeat common questions.
- Focus on different concepts.
- Use different sections of the notes.
- Every regeneration should try to produce different questions.
- Return ONLY valid JSON.
- No markdown.
- No explanation.
- No code fences.

{
  "questions": [
    {
      "question": "Question text",
      "options": [
        "Option A",
        "Option B",
        "Option C",
        "Option D"
      ],
      "answer": "Correct Option"
    }
  ]
}

Notes:
${sourceText}
`);

    const parsed = safeParseJSON(raw);

    console.log(
      "PARSED QUIZ:",
      JSON.stringify(parsed, null, 2)
    );

    const questions = Array.isArray(
      parsed?.questions
    )
      ? parsed.questions
      : Array.isArray(parsed)
        ? parsed
        : [];

    const validQuestions =
      questions.filter(
        (q) =>
          q &&
          typeof q.question ===
          "string" &&
          Array.isArray(q.options) &&
          q.options.length >= 4 &&
          q.answer
      );

    if (!validQuestions.length) {
      return res.status(500).json({
        message:
          "AI returned invalid quiz format",
      });
    }

    // Save new quiz
    note.aiContent.quiz =
      validQuestions;

    note.aiContent.generatedAt =
      new Date();

    // Safe AI history
    if (!note.aiHistory) {
      note.aiHistory = [];
    }

    note.aiHistory.push({
      type: "quiz",
      content: validQuestions,
      createdAt: new Date(),
    });
    console.log("AI HISTORY BEFORE SAVE");
    console.log(note.aiHistory);
    await note.save();

    return res.status(200).json({
      success: true,
      quiz: validQuestions,
    });
  } catch (error) {
    console.error(
      "QUIZ REGENERATE ERROR:",
      error
    );

    return res.status(500).json({
      message:
        error.message ||
        "Failed to regenerate quiz",
    });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// Flashcards
// ─────────────────────────────────────────────────────────────────────────────

router.post("/flashcards/:id", protect, async (req, res) => {
  try {
    // FIX #5 — added 404 guard (original had none)
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const sourceText = note.content || note.extractedText;
    if (!sourceText) return res.status(400).json({ message: "No content found" });

    const raw = await summaryAI(`
Create 15 flashcards.

Return ONLY valid JSON — no markdown, no explanation, no code fences.

{
  "flashcards": [
    {
      "front": "",
      "back": ""
    }
  ]
}

Notes:
${sourceText}
`);

    // FIX #2 — safe parse
    const parsed = safeParseJSON(raw);
    const cards = parsed.flashcards || parsed;

    // FIX #1 — write to aiContent.flashcards
    note.aiContent.flashcards = cards;
    await saveAIContent(note);

    note.aiHistory.push({
      type: "flashcards",
      content: cards,
      createdAt: new Date(),
    });

    await note.save();

    res.status(200).json({ flashcards: cards });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Important Questions
// ─────────────────────────────────────────────────────────────────────────────

router.post("/important-questions/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({
        message: "Note not found",
      });
    }

    const sourceText = (
      note.content ||
      note.extractedText ||
      ""
    ).slice(0, 6000);

    if (!sourceText) {
      return res.status(400).json({
        message: "No content found",
      });
    }

    const raw = await summaryAI(`
Generate 15 important exam questions from these notes.

Return ONLY a JSON array.

Rules:
- No markdown
- No code blocks
- No explanations
- No \`\`\`json

Example:
[
  "What is HTTP?",
  "Explain SMTP.",
  "What is FTP?"
]

Notes:
${sourceText}
`);

    console.log("RAW QUESTIONS RESPONSE:");
    console.log(raw);

    let questions = [];

    try {
      const cleaned = raw
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .trim();

      const parsed = JSON.parse(cleaned);

      questions = Array.isArray(parsed)
        ? parsed
        : parsed.questions || [];
    } catch (err) {
      console.log("JSON Parse Error:", err.message);

      questions = raw
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .split("\n")
        .map((q) =>
          q
            .replace(/^\d+\.\s*/, "")
            .replace(/^-\s*/, "")
            .replace(/^"\s*/, "")
            .replace(/"\s*,?\s*$/, "")
            .replace(/^\[\s*$/, "")
            .replace(/^\]\s*$/, "")
            .trim()
        )
        .filter(Boolean);
    }

    if (!questions.length) {
      return res.status(500).json({
        message: "Failed to generate questions",
      });
    }

    note.aiContent.questions = questions.map((q) => ({
      text: q,
      isImportant: false,
      markedAt: null,
    }));
    await saveAIContent(note);
    note.aiHistory.push({
      type: "importantQuestions",
      content: questions,
      createdAt: new Date(),
    });

    await note.save();

    return res.status(200).json({
      success: true,
      questions: note.aiContent.questions,
    });
  } catch (error) {
    console.error("Important Questions Error:", error);

    return res.status(500).json({
      message: error.message,
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Simplify
// ─────────────────────────────────────────────────────────────────────────────

router.post("/simplify/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const sourceText = note.content || note.extractedText;
    if (!sourceText) return res.status(400).json({ message: "No content found" });

    if (!note.aiContent.simplifyHistory) {
      note.aiContent.simplifyHistory = [];
    }

    if (note.aiContent.simplify && note.aiContent.simplify.trim()) {
      const prev = note.aiContent.simplify;
      const words = prev.trim().split(/\s+/).filter(Boolean).length;

      note.aiContent.simplifyHistory.push({
        content: prev,
        generatedAt: note.aiContent.generatedAt || new Date(),
        wordCount: words,
        readingTime: `${Math.max(1, Math.ceil(words / 200))} min`,
      });
    }

    const textToSimplify = sourceText.slice(0, 8000);

    const simplified = await summaryAI(`
Transform the following notes into simplified, student-friendly study notes.

GOAL:
Make the content easy to understand, revise, and remember for exams.

FORMAT RULES:

- Use markdown headings (#, ##, ###)
- Use clear section titles
- Use bullet points for explanations
- Use numbered lists for steps or processes
- Use short paragraphs
- Highlight important terms in bold
- Add simple examples where useful

TABLE RULES:

- Maximum 1 table in the entire response
- Use a table ONLY if it improves understanding
- Use tables only for comparisons, classifications, or differences
- Never use tables for:
  - Short Overview
  - Key Points
  - Important Concepts
  - Quick Revision

CONTENT STRUCTURE:

# Topic Name

## Short Overview
- Simple explanation
- Main idea
- Why it is important

## Key Points
### Concept 1
- Explanation
- Example

### Concept 2
- Explanation
- Example

## Important Concepts
### Term 1
- Meaning
- Key fact

### Term 2
- Meaning
- Key fact

## Quick Revision
1. Important point
2. Important point
3. Important point
4. Important point

STYLE:

- Keep language simple
- Explain difficult terms
- Make it look like exam revision notes
- Prefer bullets over tables
- Do NOT generate report-style content
- Do NOT make every section a table

Notes:
${textToSimplify}
`);

    note.aiContent.simplify = simplified;
    note.aiContent.generatedAt = new Date();

    await note.save();

    note.aiHistory.push({
      type: "simplify",
      content: simplified,
      createdAt: new Date(),
    });
    await note.save();
    res.status(200).json({ simplify: simplified });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// Chat with Note
// ─────────────────────────────────────────────────────────────────────────────
//Create New Chat Route//

router.post("/chat/new/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({
        message: "Note not found",
      });
    }

    const newChat = {
      title: "New Chat",
      messages: [],
      lastMessage: "",
    };

    note.chats.unshift(newChat);

    await note.save();

    res.status(201).json(note.chats[0]);
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
});
//chat//
router.post(
  "/chat/:noteId/:chatId",
  protect,
  async (req, res) => {
    try {
      const { message } = req.body;

      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      const chat = note.chats.id(
        req.params.chatId
      );

      if (!chat) {
        return res.status(404).json({
          message: "Chat not found",
        });
      }

      const prompt = `
You are an AI study assistant.

NOTE:
${note.extractedText || note.content}

QUESTION:
${message}
`;

      const answer = await summaryAI(
        prompt
      );

      // Save inside chat session
      chat.messages.push({
        role: "user",
        content: message,
      });

      chat.messages.push({
        role: "assistant",
        content: answer,
      });

      chat.lastMessage = message;
      chat.updatedAt = new Date();

      if (
        chat.title === "New Chat" &&
        chat.messages.length <= 2
      ) {
        chat.title = message.substring(
          0,
          30
        );
      }

      await note.save();

      console.log("Before AIHistory save");

      note.aiHistory.push({
        type: "chat",
        content: {
          question: message,
          answer,
        },
        createdAt: new Date(),
      });

      await note.save();

      res.status(200).json({ answer });
    } catch (err) {
      console.error(
        "Chat Error:",
        err
      );

      res.status(500).json({
        message: err.message,
      });
    }
  }
);
// ─────────────────────────────────────────────────────────────────────────────
// Chat History
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/chat/:noteId/:chatId",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      const chat = note.chats.id(
        req.params.chatId
      );

      if (!chat) {
        return res.status(404).json({
          message: "Chat not found",
        });
      }

      res.json(chat);
    } catch (err) {
      res.status(500).json({
        message: err.message,
      });
    }
  }
);

// Get All Chat Sessions//

router.get("/chats/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({
        message: "Note not found",
      });
    }

    res.json(note.chats || []);
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
});
//Delete Chat//

router.delete(
  "/chat/:noteId/:chatId",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      note.chats.pull(req.params.chatId);

      await note.save();

      res.json({
        message: "Chat deleted",
      });
    } catch (err) {
      res.status(500).json({
        message: err.message,
      });
    }
  }
);

//Rename Chat//

router.put(
  "/chat-title/:noteId/:chatId",
  protect,
  async (req, res) => {
    try {
      const { title } = req.body;

      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      const chat = note.chats.id(
        req.params.chatId
      );

      if (!chat) {
        return res.status(404).json({
          message: "Chat not found",
        });
      }

      chat.title = title;

      await note.save();

      res.json(chat);
    } catch (err) {
      res.status(500).json({
        message: err.message,
      });
    }
  }
);

//Search Chats//

router.get(
  "/search-chat/:id",
  protect,
  async (req, res) => {
    try {
      const { q } = req.query;

      const note = await Note.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

      const chats =
        note.chats.filter((chat) =>
          chat.title
            .toLowerCase()
            .includes(q.toLowerCase())
        );

      res.json(chats);
    } catch (err) {
      res.status(500).json({
        message: err.message,
      });
    }
  }
);

//recent chat//

router.get(
  "/recent-chats",
  protect,
  async (req, res) => {
    try {
      const notes = await Note.find({
        user: req.user._id,
      });

      const chats = [];

      notes.forEach((note) => {
        note.chats.forEach((chat) => {
          chats.push({
            noteId: note._id,
            noteTitle: note.title,

            chatId: chat._id,

            title: chat.title,

            preview:
              chat.lastMessage,

            createdAt:
              chat.createdAt,

            updatedAt:
              chat.updatedAt,
          });
        });
      });

      chats.sort(
        (a, b) =>
          new Date(
            b.updatedAt
          ) -
          new Date(
            a.updatedAt
          )
      );

      res.json(
        chats.slice(0, 5)
      );
    } catch (error) {
      res.status(500).json({
        message:
          error.message,
      });
    }
  }
);

//feedback //

router.put(
  "/chat-feedback/:noteId/:chatId/:messageId",
  protect,
  async (req, res) => {
    try {
      const { feedback } = req.body;

      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      const chat = note.chats.id(
        req.params.chatId
      );

      const message = chat.messages.id(
        req.params.messageId
      );

      message.feedback = feedback;

      await note.save();

      res.json({
        success: true,
      });
    } catch (err) {
      res.status(500).json({
        message: err.message,
      });
    }
  }
);



// ─────────────────────────────────────────────────────────────────────────────
// AI History
// ─────────────────────────────────────────────────────────────────────────────

router.get("/history/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    res.json(note.aiHistory || []);
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
});

//delete history//

router.delete(
  "/history/:id/:historyId",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      note.aiHistory = note.aiHistory.filter(
        (item) =>
          item._id.toString() !==
          req.params.historyId
      );

      await note.save();

      res.status(200).json({
        success: true,
        message: "History deleted",
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);
//ai-usage//

router.get("/ai-usage", protect, async (req, res) => {
  try {
    const notes = await Note.find({
      user: req.user._id,
    });

    let activities = [];

    notes.forEach((note) => {
      if (note.aiHistory?.length) {
        activities.push(...note.aiHistory);
      }
    });

    activities.sort(
      (a, b) =>
        new Date(b.createdAt) -
        new Date(a.createdAt)
    );

    res.json({
      activities: activities.slice(0, 10),
    });
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PDF Preview
// ─────────────────────────────────────────────────────────────────────────────

router.get("/pdf/:id", protect, async (req, res) => {
  try {
    console.log("========== PDF ROUTE ==========");
    console.log("ID:", req.params.id);
    console.log("USER:", req.user?._id);

    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    console.log("NOTE:", note);
    console.log("PDF FILE:", note?.pdfFile);

    if (!note || !note.pdfFile) {
      return res.status(404).json({
        message: "PDF not found",
      });
    }

    return res.json({
      pdfUrl: `http://localhost:5000/${note.pdfFile}`,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: error.message,
    });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// Regenerate Summary (clears cache so the next /summary call re-generates)
// ─────────────────────────────────────────────────────────────────────────────

router.post("/regenerate-summary/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    // FIX #1 — clear aiContent.summary (was note.summary = null)
    note.aiContent.summary = "";
    await note.save();

    res.json({ message: "Summary cache cleared" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PDF Downloads
// ─── Markdown cleaner ────────────────────────────────────────────────────────
// Strips ALL markdown syntax so PDFKit only ever sees plain text.
// The heading/bullet structure is preserved as plain prefixes so
// pdfSection() can detect and style them independently.
// ─── Markdown cleaner ────────────────────────────────────────────────────────
const cleanMarkdown = (text = "") => {
  return String(text)
    // Fenced code blocks → keep inner text, drop fences
    .replace(/```[\w]*\n?([\s\S]*?)```/g, (_, inner) => inner.trim())

    // Inline code
    .replace(/`([^`]+)`/g, "$1")

    // Bold + italic combined ***text*** or ___text___
    .replace(/\*{3}(.+?)\*{3}/gs, "$1")
    .replace(/_{3}(.+?)_{3}/gs, "$1")

    // Bold **text** or __text__
    .replace(/\*{2}(.+?)\*{2}/gs, "$1")
    .replace(/_{2}(.+?)_{2}/gs, "$1")

    // Italic *text* or _text_
    .replace(/\*(.+?)\*/gs, "$1")
    .replace(/_(.+?)_/gs, "$1")

    // Links [label](url) → label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")

    // Images ![alt](url) → alt
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")

    // Blockquotes
    .replace(/^>\s?/gm, "")

    // Horizontal rules
    .replace(/^[-*_]{3,}\s*$/gm, "\n")

    // Table separator rows
    .replace(/^\|?[\s:-]+\|[\s:|:-]*\|?\s*$/gm, "")

    // HTML <br> tags → newline
    .replace(/<br\s*\/?>/gi, "\n")

    // All other HTML tags
    .replace(/<[^>]+>/g, "")

    // ✅ Fix stray slashes before numbers and words (e.g. /2, /marks, /Unit)
    .replace(/\s*\/\s*(?=\d)/g, " ")
    .replace(/\s*\/\s*(?=[A-Za-z])/g, " ")

    // Stray special chars
    .replace(/[￼\uFFFD\uFFFC]/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")

    // Collapse 3+ blank lines → 2
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

// ─── Heading detector ─────────────────────────────────────────────────────────
const parseHeadingLevel = (line) => {
  const m = line.match(/^(#{1,6})\s+(.*)/);
  if (!m) return null;
  return { level: m[1].length, text: m[2].trim() };
};

// ─── Constants ────────────────────────────────────────────────────────────────
const PAGE_MARGIN = 56;
const CONTENT_WIDTH = 480;
const CELL_PAD_X = 8;
const CELL_PAD_Y = 6;
const TABLE_FONT_SZ = 10;
const LINE_HEIGHT = TABLE_FONT_SZ * 1.4;

// ─── Table helpers ────────────────────────────────────────────────────────────
const parseTableRow = (line) => {
  const trimmed = line.trim();
  if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed)) return null;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
  return cells;
};

const isTableLine = (line) => {
  const t = line.trim();
  if (!t.includes("|")) return false;
  return true;
};

// ─── Row height estimator ─────────────────────────────────────────────────────
const estimateRowHeight = (rowCells, colWidths) => {
  let maxLines = 1;
  rowCells.forEach((cell, ci) => {
    const innerW = colWidths[ci] - CELL_PAD_X * 2;
    // ✅ Word-aware line counting
    const words = (cell || "").split(" ");
    const charsPerLine = Math.max(1, Math.floor(innerW / (TABLE_FONT_SZ * 0.6)));
    let lineCount = 1;
    let currentLen = 0;
    words.forEach((word) => {
      if (currentLen + word.length > charsPerLine) {
        lineCount++;
        currentLen = word.length;
      } else {
        currentLen += word.length + 1;
      }
    });
    if (lineCount > maxLines) maxLines = lineCount;
  });
  return maxLines * LINE_HEIGHT + CELL_PAD_Y * 2;
};

// ─── Draw Table ───────────────────────────────────────────────────────────────
const drawTable = (doc, rows) => {
  if (!rows.length) return;

  const numCols = Math.max(...rows.map((r) => r.length));
  if (numCols === 0) return;

  // ✅ Column width with minimum enforcement
  const weights = Array.from({ length: numCols }, (_, ci) => {
    return Math.max(...rows.map((r) => (r[ci] || "").length), 8);
  });
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  const MIN_COL_WIDTH = 60;

  let colWidths = weights.map((w) =>
    Math.max(MIN_COL_WIDTH, Math.floor((w / totalWeight) * CONTENT_WIDTH))
  );

  // ✅ Scale down if total exceeds CONTENT_WIDTH
  const totalAssigned = colWidths.reduce((s, w) => s + w, 0);
  if (totalAssigned > CONTENT_WIDTH) {
    const scale = CONTENT_WIDTH / totalAssigned;
    colWidths = colWidths.map((w) => Math.floor(w * scale));
  }

  // Fix rounding drift on last column
  const widthUsed = colWidths.reduce((s, w) => s + w, 0);
  colWidths[colWidths.length - 1] += CONTENT_WIDTH - widthUsed;

  const startX = PAGE_MARGIN;

  rows.forEach((rowCells, rowIdx) => {
    const isHeader = rowIdx === 0;
    const rowH = estimateRowHeight(rowCells, colWidths);

    // Page-break guard
    if (doc.y + rowH > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      // ✅ Reset X after page add
      doc.x = PAGE_MARGIN;
    }

    const rowY = doc.y;

    // Row background
    doc
      .rect(startX, rowY, CONTENT_WIDTH, rowH)
      .fill(isHeader ? "#ede9fe" : rowIdx % 2 === 0 ? "#f9fafb" : "#ffffff");

    // Outer border
    doc
      .rect(startX, rowY, CONTENT_WIDTH, rowH)
      .strokeColor("#d1d5db")
      .lineWidth(0.5)
      .stroke();

    // Cell content + vertical dividers
    let cellX = startX;
    rowCells.forEach((cell, ci) => {
      const cw = colWidths[ci];

      if (ci > 0) {
        doc
          .moveTo(cellX, rowY)
          .lineTo(cellX, rowY + rowH)
          .strokeColor("#d1d5db")
          .lineWidth(0.4)
          .stroke();
      }

      // ✅ Explicit x,y + lineBreak true to prevent overflow
      doc
        .fontSize(TABLE_FONT_SZ)
        .font(isHeader ? "Helvetica-Bold" : "Helvetica")
        .fillColor(isHeader ? "#1e1b4b" : "#111827")
        .text(cell || "", cellX + CELL_PAD_X, rowY + CELL_PAD_Y, {
          width: cw - CELL_PAD_X * 2,
          lineGap: 1,
          ellipsis: false,
          lineBreak: true,
        });

      cellX += cw;
    });

    doc.y = rowY + rowH;
  });

  // ✅ Always reset X after table
  doc.x = PAGE_MARGIN;
  doc.moveDown(0.5);
};

// ─── Shared block renderer (used by pdfSection + chat route) ─────────────────
const renderBlocks = (doc, content) => {
  const cleaned = cleanMarkdown(content);
  const rawLines = cleaned.split("\n");

  const blocks = [];
  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i];
    if (isTableLine(line)) {
      const tableLines = [];
      while (i < rawLines.length && isTableLine(rawLines[i])) {
        tableLines.push(rawLines[i]);
        i++;
      }
      blocks.push({ type: "table", lines: tableLines });
    } else {
      blocks.push({ type: "text", lines: [line] });
      i++;
    }
  }

  blocks.forEach((block) => {
    if (block.type === "table") {
      const rows = block.lines
        .map(parseTableRow)
        .filter((r) => r !== null && r.length > 0);
      if (rows.length) drawTable(doc, rows);
      // ✅ Reset X after every table
      doc.x = PAGE_MARGIN;
      doc.moveDown(0.5);
      return;
    }

    const line = block.lines[0].trim();
    if (!line) { doc.moveDown(0.25); return; }

    // Heading
    const heading = parseHeadingLevel(line);
    if (heading) {
      const sizes  = [14, 12, 11, 11, 11, 11];
      const colors = ["#111827", "#1f2937", "#374151", "#374151", "#374151", "#374151"];
      const gaps   = [0.5, 0.4, 0.3, 0.3, 0.3, 0.3];
      const lvl = Math.min(heading.level - 1, 5);
      doc.moveDown(gaps[lvl]);
      doc
        .fontSize(sizes[lvl])
        .font("Helvetica-Bold")
        .fillColor(colors[lvl])
        // ✅ explicit x, y
        .text(heading.text, PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
      doc.moveDown(0.2);
      return;
    }

    // Numbered list
    if (/^\d+\.\s+/.test(line)) {
      const m = line.match(/^(\d+)\.\s+(.*)/);
      doc
        .fontSize(11)
        .font("Helvetica")
        .fillColor("#111827")
        // ✅ explicit x, y
        .text(`${m[1]}.  ${m[2]}`, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH - 16,
          indent: 16,
        });
      doc.moveDown(0.1);
      return;
    }

    // ✅ Nested bullet — check BEFORE regular bullet
    if (/^\s+[-•*]\s+/.test(line)) {
      const indent = line.match(/^(\s+)/)?.[1]?.length || 2;
      const rest = line.replace(/^\s+[-•*]\s+/, "");
      const indentPx = Math.min(indent * 8, 48);
      doc
        .fontSize(10.5)
        .font("Helvetica")
        .fillColor("#374151")
        // ✅ explicit x, y
        .text(`◦ ${rest}`, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH - indentPx,
          indent: indentPx,
          lineGap: 2,
        });
      doc.moveDown(0.1);
      return;
    }

    // Regular bullet
    if (/^[-•*]\s+/.test(line)) {
      const rest = line.replace(/^[-•*]\s+/, "");
      doc
        .fontSize(11)
        .font("Helvetica")
        .fillColor("#111827")
        // ✅ explicit x, y
        .text(`• ${rest}`, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH,
          indent: 14,
          lineGap: 2,
        });
      doc.moveDown(0.1);
      return;
    }

    // Plain paragraph
    doc
      .fontSize(11)
      .font("Helvetica")
      .fillColor("#111827")
      // ✅ explicit x, y
      .text(line, PAGE_MARGIN, doc.y, {
        width: CONTENT_WIDTH,
        align: "left",
        lineGap: 2,
      });
    doc.moveDown(0.15);
  });
};

// ─── PDF section renderer ────────────────────────────────────────────────────
const pdfSection = (doc, title, content = "") => {
  // ✅ Section title with constrained width
  doc
    .fontSize(12)
    .font("Helvetica-Bold")
    .fillColor("#1e1b4b")
    .text(title.toUpperCase(), PAGE_MARGIN, doc.y, {
      width: CONTENT_WIDTH,
      characterSpacing: 0.8,
      lineBreak: true,
    });

  const titleY = doc.y;
  doc
    .moveTo(PAGE_MARGIN, titleY + 2)
    .lineTo(PAGE_MARGIN + CONTENT_WIDTH, titleY + 2)
    .strokeColor("#6366f1")
    .lineWidth(1.5)
    .stroke();

  doc.moveDown(0.8);

  // ✅ Use shared block renderer
  renderBlocks(doc, content);

  doc.moveDown(0.6);
};

// ─── PDF document factory ─────────────────────────────────────────────────────
const createStyledPDF = (res, filename, noteTitle = "") => {
  const PDFDocument = require("pdfkit");

  const doc = new PDFDocument({
    margin: PAGE_MARGIN,
    size: "A4",
    info: {
      Title: noteTitle || filename,
      Author: "AI Study Notes",
      Creator: "AI Study Notes App",
    },
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${encodeURIComponent(filename)}"`
  );
  doc.pipe(res);

  let isFirstPage = true;
  doc.on("pageAdded", () => {
    if (isFirstPage) { isFirstPage = false; return; }
    addPageHeader(doc, noteTitle);
  });

  addPageHeader(doc, noteTitle);
  return doc;
};

// ─── Page header ─────────────────────────────────────────────────────────────
const addPageHeader = (doc, noteTitle = "") => {
  const top = doc.page.margins.top - 30;

  doc
    .fontSize(8)
    .font("Helvetica")
    .fillColor("#9ca3af")
    // ✅ Fixed: removed extra `top` argument that was causing bug
    .text("AI Study Notes", PAGE_MARGIN, top, {
      continued: true,
      width: CONTENT_WIDTH,
    })
    .text(noteTitle ? `  ·  ${noteTitle}` : "", { align: "right" });

  doc
    .moveTo(PAGE_MARGIN, top + 12)
    .lineTo(PAGE_MARGIN + CONTENT_WIDTH, top + 12)
    .strokeColor("#e5e7eb")
    .lineWidth(0.5)
    .stroke();

  doc.y = doc.page.margins.top;
  doc.fillColor("#111827");
};
// ─── Route: download summary ──────────────────────────────────────────────────
router.get("/download-summary/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const doc = createStyledPDF(
      res,
      "summary.pdf",
      note.title || "AI Summary"
    );

    pdfSection(
      doc,
      "AI Summary",
      note.aiContent?.summary || "No summary generated yet."
    );

    doc.end();
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({ message: error.message });
    }
  }
});

router.get("/download-quiz/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const doc = new PDFDocument();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=quiz.pdf");
    doc.pipe(res);

    doc.fontSize(18).font("Helvetica-Bold").text("AI Quiz").moveDown(1);

    const quiz = note.aiContent?.quiz || [];
    if (quiz.length === 0) {
      doc.fontSize(11).font("Helvetica").text("No quiz generated yet.");
    } else {
      quiz.forEach((q, i) => {
        // FIX #6 — render each question properly instead of [object Object]
        doc.fontSize(12).font("Helvetica-Bold").text(`Q${i + 1}. ${q.question}`);
        doc.moveDown(0.3);
        (q.options || []).forEach((opt, j) => {
          const letter = ["A", "B", "C", "D"][j] || j + 1;
          doc.fontSize(11).font("Helvetica").text(`  ${letter}. ${opt}`);
        });
        doc.fontSize(11).font("Helvetica-Oblique").text(`  Answer: ${q.answer}`);
        doc.moveDown(0.8);
      });
    }

    doc.end();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/download-flashcards/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const doc = new PDFDocument();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=flashcards.pdf");
    doc.pipe(res);

    doc.fontSize(18).font("Helvetica-Bold").text("AI Flashcards").moveDown(1);

    const cards = note.aiContent?.flashcards || [];
    if (cards.length === 0) {
      doc.fontSize(11).font("Helvetica").text("No flashcards generated yet.");
    } else {
      cards.forEach((card, i) => {
        // FIX #6 — render front/back properly
        doc.fontSize(12).font("Helvetica-Bold").text(`Card ${i + 1}`);
        doc.fontSize(11).font("Helvetica").text(`Front: ${card.front}`);
        doc.fontSize(11).font("Helvetica-Oblique").text(`Back:  ${card.back}`);
        doc.moveDown(0.8);
      });
    }

    doc.end();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/download-important/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const doc = new PDFDocument();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=important-questions.pdf");
    doc.pipe(res);

    doc.fontSize(18).font("Helvetica-Bold").text("Important Questions").moveDown(1);

    const questions = note.aiContent?.questions || [];
    if (questions.length === 0) {
      doc.fontSize(11).font("Helvetica").text("No questions generated yet.");
    } else {
      questions.forEach((q, i) => {
        const questionText =
          typeof q === "string"
            ? q
            : q?.text || "Question";

        doc
          .fontSize(11)
          .font("Helvetica")
          .text(`${i + 1}. ${questionText}`);

        if (q?.isImportant) {
          doc
            .fontSize(9)
            .font("Helvetica-Bold")
            .text("★ Important");
        }

        doc.moveDown(0.5);
      });
    }

    doc.end();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

//Download Simplified Notes PDF//

router.get(
  "/download-simplify/:id",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      const doc = createStyledPDF(
        res,
        "simplified-notes.pdf",
        note.title || "Simplified Notes"
      );

      pdfSection(
        doc,
        "Simplified Notes",
        note.aiContent?.simplify ||
        note.aiContent?.simplifiedNotes ||
        "No simplified notes generated yet."
      );

      doc.end();
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          message: error.message,
        });
      }
    }
  }
);
//download chats//

router.get(
  "/download-chat/:noteId/:chatId",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.noteId,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      const chat = note.chats?.find(
        (c) => c._id.toString() === req.params.chatId
      );

      if (!chat) {
        return res.status(404).json({
          message: "Chat not found",
        });
      }

      // ✅ Truncate title so it doesn't get cut off
      const chatTitle = chat.title
        ? chat.title.length > 40
          ? chat.title.substring(0, 40) + "..."
          : chat.title
        : "AI Chat";

      const doc = createStyledPDF(
        res,
        "chat-history.pdf",
        note.title || "Chat History"
      );

      // ✅ Chat title section
      doc
        .fontSize(13)
        .font("Helvetica-Bold")
        .fillColor("#1e1b4b")
        .text(`CHAT: ${chatTitle.toUpperCase()}`, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH,  // ✅ constrain width
        });

      const titleY = doc.y;
      doc
        .moveTo(PAGE_MARGIN, titleY + 2)
        .lineTo(PAGE_MARGIN + CONTENT_WIDTH, titleY + 2)
        .strokeColor("#6366f1")
        .lineWidth(1.5)
        .stroke();

      doc.moveDown(1);

      // ✅ Render each message with markdown + table support
      chat.messages?.forEach((msg, index) => {
        const isUser = msg.role === "user";

        // Message label
        doc
          .fontSize(10)
          .font("Helvetica-Bold")
          .fillColor(isUser ? "#6366f1" : "#059669")
          .text(
            isUser ? "You" : "AI Assistant",
            PAGE_MARGIN,
            doc.y,
            { width: CONTENT_WIDTH }
          );

        doc.moveDown(0.2);

        if (isUser) {
          // ✅ User messages: plain text, no markdown needed
          doc
            .fontSize(11)
            .font("Helvetica")
            .fillColor("#111827")
            .text(msg.content || "", PAGE_MARGIN, doc.y, {
              width: CONTENT_WIDTH,
              lineGap: 2,
            });
        } else {
          // ✅ AI messages: use pdfSection content renderer (handles markdown + tables)
          const cleaned = cleanMarkdown(msg.content || "");
          const rawLines = cleaned.split("\n");

          const blocks = [];
          let i = 0;
          while (i < rawLines.length) {
            const line = rawLines[i];
            if (isTableLine(line)) {
              const tableLines = [];
              while (i < rawLines.length && isTableLine(rawLines[i])) {
                tableLines.push(rawLines[i]);
                i++;
              }
              blocks.push({ type: "table", lines: tableLines });
            } else {
              blocks.push({ type: "text", lines: [line] });
              i++;
            }
          }

          blocks.forEach((block) => {
            if (block.type === "table") {
              const rows = block.lines
                .map(parseTableRow)
                .filter((r) => r !== null && r.length > 0);
              if (rows.length) drawTable(doc, rows);
              // ✅ Reset X after table
              doc.x = PAGE_MARGIN;
              doc.moveDown(0.5);
              return;
            }

            const line = block.lines[0].trim();
            if (!line) { doc.moveDown(0.25); return; }

            const heading = parseHeadingLevel(line);
            if (heading) {
              const sizes = [13, 12, 11, 11, 11, 11];
              const colors = ["#111827", "#1f2937", "#374151", "#374151", "#374151", "#374151"];
              const lvl = Math.min(heading.level - 1, 5);
              doc.moveDown(0.3);
              doc
                .fontSize(sizes[lvl])
                .font("Helvetica-Bold")
                .fillColor(colors[lvl])
                .text(heading.text, PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
              doc.moveDown(0.2);
              return;
            }

            if (/^\s+[-•*]\s+/.test(line)) {
              const indent = line.match(/^(\s+)/)?.[1]?.length || 2;
              const rest = line.replace(/^\s+[-•*]\s+/, "");
              const indentPx = Math.min(indent * 8, 48);
              doc
                .fontSize(10.5)
                .font("Helvetica")
                .fillColor("#374151")
                .text(`◦ ${rest}`, PAGE_MARGIN, doc.y, {
                  width: CONTENT_WIDTH - indentPx,
                  indent: indentPx,
                  lineGap: 2,
                });
              doc.moveDown(0.1);
              return;
            }

            if (/^[-•*]\s+/.test(line)) {
              const rest = line.replace(/^[-•*]\s+/, "");
              doc
                .fontSize(11)
                .font("Helvetica")
                .fillColor("#111827")
                .text(`• ${rest}`, PAGE_MARGIN, doc.y, {
                  width: CONTENT_WIDTH,
                  indent: 14,
                  lineGap: 2,
                });
              doc.moveDown(0.1);
              return;
            }

            if (/^\d+\.\s+/.test(line)) {
              const m = line.match(/^(\d+)\.\s+(.*)/);
              doc
                .fontSize(11)
                .font("Helvetica")
                .fillColor("#111827")
                .text(`${m[1]}.  ${m[2]}`, PAGE_MARGIN, doc.y, {
                  width: CONTENT_WIDTH - 16,
                  indent: 16,
                });
              doc.moveDown(0.1);
              return;
            }

            doc
              .fontSize(11)
              .font("Helvetica")
              .fillColor("#111827")
              .text(line, PAGE_MARGIN, doc.y, {
                width: CONTENT_WIDTH,
                align: "left",
                lineGap: 2,
              });
            doc.moveDown(0.15);
          });
        }

        // Divider between messages
        if (index < chat.messages.length - 1) {
          doc.moveDown(0.4);
          doc
            .moveTo(PAGE_MARGIN, doc.y)
            .lineTo(PAGE_MARGIN + CONTENT_WIDTH, doc.y)
            .strokeColor("#e5e7eb")
            .lineWidth(0.5)
            .stroke();
          doc.moveDown(0.5);
        }

        doc.moveDown(0.5);
      });

      doc.end();
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          message: error.message,
        });
      }
    }
  }
);
//download study pack //

router.get(
  "/download-study-pack/:id",
  protect,
  async (req, res) => {
    try {
      const note = await Note.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      const doc = new PDFDocument({
        margin: 50,
      });

      res.setHeader(
        "Content-Type",
        "application/pdf"
      );

      res.setHeader(
        "Content-Disposition",
        `attachment; filename=study-pack-${note._id}.pdf`
      );

      doc.pipe(res);

      // Cover Page
      doc
        .fontSize(24)
        .font("Helvetica-Bold")
        .text("AI Study Pack", {
          align: "center",
        });

      doc.moveDown();

      doc
        .fontSize(16)
        .font("Helvetica")
        .text(note.title || "Study Notes", {
          align: "center",
        });

      doc.moveDown(2);

      doc
        .fontSize(12)
        .text(
          `Generated: ${new Date().toLocaleDateString()}`
        );

      doc.addPage();

      // Summary
      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .text("AI Summary");

      doc.moveDown();

      doc
      pdfSection(
        doc,
        "AI Summary",
        note.aiContent?.summary || "No summary generated."
      );
      doc.addPage();

      // Quiz
      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .text("Quiz");

      doc.moveDown();

      const quiz =
        note.aiContent?.quiz || [];

      if (quiz.length) {
        quiz.forEach((q, i) => {
          doc
            .fontSize(12)
            .font("Helvetica-Bold")
            .text(
              `${i + 1}. ${q.question}`
            );

          (q.options || []).forEach(
            (opt) => {
              doc
                .fontSize(11)
                .font("Helvetica")
                .text(`• ${opt}`);
            }
          );

          doc.moveDown(0.5);
        });
      } else {
        doc.text(
          "No quiz generated."
        );
      }

      doc.addPage();

      // Flashcards
      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .text("Flashcards");

      doc.moveDown();

      const flashcards =
        note.aiContent?.flashcards ||
        [];

      if (flashcards.length) {
        flashcards.forEach(
          (card, i) => {
            doc
              .fontSize(12)
              .font("Helvetica-Bold")
              .text(
                `Card ${i + 1}`
              );

            doc
              .fontSize(11)
              .font("Helvetica")
              .text(
                `Front: ${card.front}`
              );

            doc.text(
              `Back: ${card.back}`
            );

            doc.moveDown();
          }
        );
      } else {
        doc.text(
          "No flashcards generated."
        );
      }

      doc.addPage();

      // Questions
      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .text("Important Questions");

      doc.moveDown();

      const questions =
        note.aiContent?.questions ||
        [];

      if (questions.length) {
        questions.forEach(
          (q, i) => {
            doc
              .fontSize(11)
              .font("Helvetica")
              .text(
                `${i + 1}. ${q.text || q
                }`
              );
            doc.moveDown(0.5);
          }
        );
      } else {
        doc.text(
          "No questions generated."
        );
      }

      doc.addPage();

      // Simplified Notes
      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .text("Simplified Notes");

      doc.moveDown();

      doc
        .fontSize(11)
        .font("Helvetica")
        .text(
          note.aiContent
            ?.simplifiedNotes ||
          note.aiContent
            ?.simplify ||
          "No simplified notes generated."
        );

      doc.end();
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

// Add this NEW route to noteRoutes.js
// ─────────────────────────────────────────────────────────────────────────────
// Mark Question Important (NEW)
// ─────────────────────────────────────────────────────────────────────────────
router.post("/questions/mark-important/:id", protect, async (req, res) => {
  try {
    console.log("MARK IMPORTANT ROUTE HIT", {
      noteId: req.params.id,
      questionText: req.body.questionText,
    });

    const { questionText } = req.body;

    if (!questionText) {
      return res.status(400).json({ message: "questionText is required" });
    }

    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({ message: "Note not found" });
    }

    const index = note.aiContent.questions.findIndex(
      (q) => q.text === questionText
    );

    if (index === -1) {
      return res.status(404).json({ message: "Question not found" });
    }

    const currentlyImportant = note.aiContent.questions[index].isImportant === true;

    if (!currentlyImportant) {
      // Marking important — guard against duplicates (same text already flagged elsewhere)
      const isDuplicate = note.aiContent.questions.some(
        (q, i) => i !== index && q.text === questionText && q.isImportant === true
      );

      if (isDuplicate) {
        return res.status(400).json({ message: "Question already marked as important" });
      }

      note.aiContent.questions[index].isImportant = true;
      note.aiContent.questions[index].markedAt = new Date();
    } else {
      // Unmarking
      note.aiContent.questions[index].isImportant = false;
      note.aiContent.questions[index].markedAt = null;
    }

    console.log("QUESTION TOGGLED", {
      questionText,
      isImportant: note.aiContent.questions[index].isImportant,
      markedAt: note.aiContent.questions[index].markedAt,
    });

    // Required so Mongoose detects the nested-array mutation
    note.markModified("aiContent.questions");
    await note.save();

    console.log("NOTE SAVED", { noteId: note._id });

    const importantCount = note.aiContent.questions.filter(
      (q) => q.isImportant === true
    ).length;

    return res.status(200).json({
      success: true,
      questions: note.aiContent.questions,   // full updated array → frontend replaces local state
      importantCount,
    });
  } catch (error) {
    console.error("MARK IMPORTANT ERROR", error);
    return res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Regenerate Questions (FIXED - saves to history first)
// ─────────────────────────────────────────────────────────────────────────────
router.post("/questions/regenerate/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!note) {
      return res.status(404).json({
        message: "Note not found",
      });
    }

    const sourceText =
      note.content || note.extractedText;

    if (!sourceText) {
      return res.status(400).json({
        message: "No content found",
      });
    }

    if (!note.aiContent.questionHistory) {
      note.aiContent.questionHistory = [];
    }

    // Save current questions to history
    if (
      note.aiContent.questions &&
      note.aiContent.questions.length > 0
    ) {
      note.aiContent.questionHistory.push({
        questions: note.aiContent.questions,
        generatedAt: new Date(),
        importantCount:
          note.aiContent.questions.filter(
            (q) => q.isImportant
          ).length,
        totalCount:
          note.aiContent.questions.length,
      });
    }

    const raw = await summaryAI(`
You are an exam paper setter.

Generate EXACTLY 15 NEW exam questions.

CRITICAL RULES:
- NEVER repeat any question from Previous Questions.
- Questions must be completely different.
- Focus on different concepts, topics, examples and sections.
- If a topic was already used, avoid it.
- Create fresh wording and fresh question styles.
- Return ONLY valid JSON.
- No markdown.
- No explanation.

Previous Questions:
${note.aiContent.questions
        .map((q) => q.text)
        .join("\n")}

Return:

{
  "questions": [
    "Question 1",
    "Question 2"
  ]
}

Study Notes:
${sourceText}
`);

    const parsed = safeParseJSON(raw);

    const questions =
      parsed.questions || [];

    note.aiContent.questions =
      questions.map((q) => ({
        text:
          typeof q === "string"
            ? q
            : q.text || "",
        isImportant: false,
        markedAt: null,
      }));

    note.aiContent.generatedAt =
      new Date();

    note.markModified(
      "aiContent.questions"
    );

    note.markModified(
      "aiContent.questionHistory"
    );

    if (!note.aiHistory) {
      note.aiHistory = [];
    }

    note.aiHistory.push({
      type: "importantQuestions",
      content: note.aiContent.questions,
      createdAt: new Date(),
    });

    console.log(
      "BEFORE SAVE:",
      JSON.stringify(note.aiContent.questions, null, 2)
    );
    await note.save();

    res.status(200).json({
      questions:
        note.aiContent.questions,
      historyCount:
        note.aiContent
          .questionHistory.length,
    });
  } catch (error) {
    console.error(
      "REGENERATE QUESTIONS ERROR:",
      error
    );

    res.status(500).json({
      message: error.message,
    });
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// Get Question History
// ─────────────────────────────────────────────────────────────────────────────
router.get("/questions/history/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    res.status(200).json(note.aiContent.questionHistory || []);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Restore Question Set from History
// ─────────────────────────────────────────────────────────────────────────────
router.post("/questions/restore/:id", protect, async (req, res) => {
  try {
    const { id } = req.params;
    const { historyId } = req.body;

    const note = await Note.findOne({ _id: id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const historyItem = note.aiContent.questionHistory.find(h => h._id.toString() === historyId);
    if (!historyItem) return res.status(404).json({ message: "History item not found" });

    // Restore questions
    note.aiContent.questions = historyItem.questions.map(q => ({
      text: q.text,
      isImportant: q.isImportant,
      markedAt: new Date()
    }));

    note.aiContent.generatedAt = new Date();
    await note.save();

    res.status(200).json({
      message: "Questions restored successfully",
      questions: note.aiContent.questions
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Delete Question Set from History
// ─────────────────────────────────────────────────────────────────────────────
router.delete("/questions/history/:id/:historyId", protect, async (req, res) => {
  try {
    const { id, historyId } = req.params;

    const note = await Note.findOne({ _id: id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    note.aiContent.questionHistory = note.aiContent.questionHistory.filter(
      h => h._id.toString() !== historyId
    );

    await note.save();

    res.status(200).json({ message: "History item deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Download All Questions PDF (FIXED)
// ─────────────────────────────────────────────────────────────────────────────
router.get("/download-all-questions/:id", protect, async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, user: req.user._id });
    if (!note) return res.status(404).json({ message: "Note not found" });

    const doc = new PDFDocument();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename=important-questions-${note._id}.pdf`);
    doc.pipe(res);

    doc.fontSize(20).font("Helvetica-Bold").text("Important Questions", { align: "center" });
    doc.moveDown(0.5);
    doc.fontSize(12).font("Helvetica").text(note.title || "Study Notes", { align: "center" });
    doc.moveDown(1);

    const questions = note.aiContent.questions || [];
    const importantQuestions = questions.filter(q => q.isImportant);

    if (importantQuestions.length === 0) {
      doc.fontSize(14).font("Helvetica").text("No important questions marked yet.", { align: "center" });
    } else {
      doc.fontSize(14).font("Helvetica-Bold").text(`Total: ${importantQuestions.length} important questions`);
      doc.moveDown(1);

      questions.forEach((q, i) => {
        const questionText =
          typeof q === "string"
            ? q
            : q?.text || "Question";

        doc
          .fontSize(11)
          .font("Helvetica")
          .text(`${i + 1}. ${questionText}`);

        if (q?.isImportant) {
          doc
            .fontSize(9)
            .font("Helvetica-Bold")
            .text("★ Important");
        }

        doc.moveDown(0.5);
      });
    }

    doc.moveDown(2);
    doc.fontSize(10).font("Helvetica-Oblique").text(`Generated on: ${new Date().toLocaleDateString()}`, { align: "center" });

    doc.end();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;