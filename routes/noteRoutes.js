const express = require("express");
const Note = require("../models/note");

const {
  protect,
} = require("../middleware/authMiddleware");

const router = express.Router();


// CREATE NOTE

router.post(
  "/create",
  protect,
  async (req, res) => {
    try {
      const {
        title,
        subject,
        content,
        tags,
      } = req.body;

      const note =
        await Note.create({
          title,
          subject,
          content,
          tags,
          user: req.user._id,
        });

      res.status(201).json(note);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);


// GET ALL NOTES

router.get(
  "/all",
  protect,
  async (req, res) => {
    try {
      const page =
        Number(req.query.page) || 1;

      const limit = 10;

      const notes =
        await Note.find({
          user: req.user._id,
        })
          .skip(
            (page - 1) * limit
          )
          .limit(limit)
          .sort({
            createdAt: -1,
          });

      res.status(200).json(notes);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);


// SEARCH NOTES

router.get(
  "/search",
  protect,
  async (req, res) => {
    try {
      const query =
        req.query.query || "";

      const notes =
        await Note.find({
          user: req.user._id,
          $or: [
            {
              title: {
                $regex: query,
                $options: "i",
              },
            },
            {
              subject: {
                $regex: query,
                $options: "i",
              },
            },
            {
              content: {
                $regex: query,
                $options: "i",
              },
            },
          ],
        });

      res.status(200).json(notes);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);
// DASHBOARD

router.get(
  "/dashboard",
  protect,
  async (req, res) => {
    try {
      const notes = await Note.find({
        user: req.user._id,
      });

      const totalNotes = notes.length;

      const favoriteNotes = notes.filter(
        (n) => n.isFavorite
      ).length;

      const pdfUploads = notes.filter(
        (n) => n.pdfFile
      ).length;

      const summaries = notes.filter(
        (n) =>
          n.aiContent?.summary &&
          n.aiContent.summary.trim() !== ""
      ).length;

      const quizzes = notes.filter(
        (n) =>
          n.aiContent?.quiz &&
          n.aiContent.quiz.length > 0
      ).length;

      const flashcards = notes.filter(
        (n) =>
          n.aiContent?.flashcards &&
          n.aiContent.flashcards.length > 0
      ).length;

      const aiGenerations =
        summaries +
        quizzes +
        flashcards;

      const latestAI = await Note.findOne({
        user: req.user._id,
        "aiContent.generatedAt": {
          $ne: null,
        },
      }).sort({
        "aiContent.generatedAt": -1,
      });

      res.json({
        totalNotes,
        favoriteNotes,
        pdfUploads,

        summaries,

        quizzes,
        quizGenerated: quizzes,

        flashcards,
        flashcardsGenerated:
          flashcards,

        aiGenerations,

        lastAIGenerationAt:
          latestAI?.aiContent
            ?.generatedAt || null,
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);
// RECENT NOTES

router.get(
  "/recent",
  protect,
  async (req, res) => {
    try {
      const notes =
        await Note.find({
          user: req.user._id,
        })
          .sort({
            createdAt: -1,
          })
          .limit(5);

      res.json(notes);
    } catch (error) {
      res.status(500).json({
        message:
          error.message,
      });
    }
  }
);


//GET FAVORITES //
router.get(
  "/favorites",
  protect,
  async (req, res) => {
    try {
      const notes = await Note.find({
        user: req.user._id,
        isFavorite: true,
      });

      res.status(200).json(notes);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);
//TOGGLE FAVORITE//

router.put(
  "/favorite/:id",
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

      note.isFavorite =
        !note.isFavorite;

      await note.save();

      res.status(200).json(note);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

//ADD TAGS//

router.put(
  "/tags/:id",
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

      note.tags = req.body.tags;

      await note.save();

      res.status(200).json(note);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

//GET SINGLE NOTE//

router.get(
  "/:id",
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

      res.status(200).json(note);
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

//UPDATE NOTE//

router.put(
  "/:id",
  protect,
  async (req, res) => {
    try {
      const {
        title,
        subject,
        content,
        tags,
      } = req.body;
      const note = await Note.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

      if (!note) {
        return res.status(404).json({
          message: "Note not found",
        });
      }

      note.title = title || note.title;
      note.subject = subject || note.subject;
      note.content = content || note.content;

      if (tags) {
        note.tags = tags;
      }
      const updatedNote =
        await note.save();

      res.status(200).json(
        updatedNote
      );
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

//DELETE NOTE//

router.delete(
  "/:id",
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

      await note.deleteOne();

      res.status(200).json({
        message:
          "Note deleted successfully",
      });
    } catch (error) {
      res.status(500).json({
        message: error.message,
      });
    }
  }
);

module.exports = router;