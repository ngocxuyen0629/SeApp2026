package com.seapp.pdf;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.client.RestClientException;

import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.PaperPdfDto;
import com.seapp.dto.paper.UpdateProjectPaperRequest;
import com.seapp.entity.ProjectPaperPdf;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperPdfRepository;
import com.seapp.service.PaperService;
import com.seapp.service.ProjectAccessService;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;

/** Stores the original upload, optionally against a paper already in the project. */
@Service
@RequiredArgsConstructor
public class ProjectPaperPdfStorage {
    private static final long MAX_FILE_BYTES = 20 * 1024 * 1024;
    private static final byte[] PDF_SIGNATURE = "%PDF-".getBytes(StandardCharsets.US_ASCII);
    private static final UpdateProjectPaperRequest SELECT_FOR_M4 =
            new UpdateProjectPaperRequest(RelevanceStatus.SELECTED, null, null);

    private final ProjectAccessService projectAccess;
    private final ProjectPaperPdfRepository uploads;
    private final PaperService papers;
    private final EntityManager entityManager;
    private final TransactionTemplate tx;
    private final AiServiceClient aiClient;

    public PaperPdfDto upload(UUID userId, UUID projectId, MultipartFile file, String title, UUID paperId) {
        projectAccess.requireOwned(userId, projectId);
        byte[] pdf = pdfBytes(file);
        String digest = sha256(pdf);
        if (paperId != null) {
            verifyPaperTitle(pdf, papers.detail(userId, projectId, paperId).paper().title());
        }
        AiServiceClient.PdfMetadata metadata = paperId == null ? readMetadata(pdf) : null;
        String name = displayTitle(title == null || title.isBlank()
                ? (metadata == null ? null : metadata.title()) : title, file.getOriginalFilename());
        List<String> authors = metadata == null || metadata.author() == null ? List.of()
                : Arrays.stream(metadata.author().split(";")).map(String::strip).filter(author -> !author.isBlank()).toList();
        return tx.execute(status -> {
            entityManager.lock(projectAccess.requireOwned(userId, projectId), LockModeType.PESSIMISTIC_WRITE);
            var target = paperId == null ? null : papers.detail(userId, projectId, paperId).paper();
            var alreadySaved = uploads.findFirstByProjectIdAndSha256AndPaperIdIsNotNullOrderByConfirmedAtDescIdDesc(
                    projectId, digest);
            if (alreadySaved.isPresent()) {
                var saved = alreadySaved.get();
                if (target == null) {
                    papers.linkPaper(userId, projectId, saved.getPaperId());
                    papers.updateProjectPaper(userId, projectId, saved.getPaperId(), SELECT_FOR_M4);
                } else if (!paperId.equals(saved.getPaperId())) {
                    throw new ApiException(ErrorCode.INVALID_REQUEST, "This PDF is already attached to another paper.",
                            HttpStatus.CONFLICT);
                } else {
                    uploads.findById(saved.getId()).orElseThrow().setConfirmedAt(Instant.now());
                }
                return new PaperPdfDto(saved.getId(), saved.getPaperId(), saved.getTitle());
            }
            var paper = target == null ? papers.addPaper(userId, projectId,
                    new AddPaperRequest(name, null, null, null, null, null, null, null, authors)).paper() : target;
            Instant now = Instant.now();
            var saved = uploads.save(ProjectPaperPdf.builder()
                    .projectId(projectId).paperId(paper.id()).title(paper.title()).sha256(digest)
                    .benchmarkKey("stored").pdf(pdf).readStatus("stored").evidence("{}").reviewReasons("[]")
                    .createdAt(now).confirmedAt(now).build());
            if (target == null) {
                papers.updateProjectPaper(userId, projectId, paper.id(), SELECT_FOR_M4);
            }
            return new PaperPdfDto(saved.getId(), paper.id(), paper.title());
        });
    }

    private AiServiceClient.PdfMetadata readMetadata(byte[] pdf) {
        try {
            return aiClient.readPdfMetadata(pdf);
        } catch (RestClientException ignored) {
            return null;
        }
    }

    private void verifyPaperTitle(byte[] pdf, String title) {
        AiServiceClient.PdfMetadata metadata;
        try {
            metadata = aiClient.readPdfMetadata(pdf, title);
        } catch (RestClientException exception) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "PDF verification is unavailable. Please try again.",
                    HttpStatus.BAD_GATEWAY);
        }
        if (metadata == null || metadata.titleMatches() == null) {
            throw new IllegalArgumentException("Could not read this PDF. Choose a readable copy of the paper.");
        }
        if (!metadata.titleMatches()) {
            throw new IllegalArgumentException("Could not match this PDF to the paper's title. Choose the PDF for this paper.");
        }
    }

    public byte[] file(UUID userId, UUID projectId, UUID uploadId) {
        projectAccess.requireOwned(userId, projectId);
        return uploads.findByIdAndProjectId(uploadId, projectId, ProjectPaperPdfRepository.FileContent.class)
                .filter(row -> row.getPaperId() != null)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy tệp PDF.")).getPdf();
    }

    public List<PaperPdfDto> list(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        return uploads.findByProjectIdAndPaperIdIsNotNullOrderByCreatedAtDesc(projectId).stream()
                .map(row -> new PaperPdfDto(row.getId(), row.getPaperId(), row.getTitle())).toList();
    }

    private static byte[] pdfBytes(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("Vui lòng chọn một tệp PDF.");
        }
        if (file.getSize() > MAX_FILE_BYTES) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Tệp PDF vượt quá giới hạn 20 MiB.",
                    HttpStatus.CONTENT_TOO_LARGE);
        }
        try {
            byte[] bytes = file.getBytes();
            if (bytes.length < PDF_SIGNATURE.length
                    || !Arrays.equals(bytes, 0, PDF_SIGNATURE.length, PDF_SIGNATURE, 0, PDF_SIGNATURE.length)) {
                throw new IllegalArgumentException("Tệp đã chọn không phải là PDF.");
            }
            return bytes;
        } catch (IOException exception) {
            throw new IllegalArgumentException("Không thể lưu tệp PDF.", exception);
        }
    }

    private static String displayTitle(String title, String filename) {
        String value = title == null || title.isBlank()
                ? (filename == null ? "" : filename.replaceFirst("^.*[/\\\\]", "").replaceFirst("(?i)\\.pdf$", ""))
                : title;
        value = value.replace("\0", "").strip();
        return value.isBlank() ? "Tài liệu PDF" : value.codePoints().limit(500)
                .collect(StringBuilder::new, StringBuilder::appendCodePoint, StringBuilder::append).toString();
    }

    private static String sha256(byte[] pdf) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(pdf));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }
}
