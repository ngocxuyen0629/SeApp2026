package com.seapp.repository;

import org.springframework.data.jpa.repository.JpaRepository;
import com.seapp.entity.User;

import java.util.Optional;
import java.util.UUID;

public interface UserRepository extends JpaRepository<User, UUID> {
    Optional<User> findByEmail(String email);

    boolean existsByEmail(String email);

    // ---------------------------------------------------------------------
    // TẠM COMMENT: 2 method dưới đây chưa dùng được vì entity User hiện CHƯA có
    // field `phoneNumber`, và bảng `users` (V2__full_schema.sql) cũng CHƯA có cột
    // `phone_number`. Nếu bỏ comment mà chưa thêm field + cột, Spring Data sẽ lỗi
    // ngay lúc khởi động:
    //   PropertyReferenceException: No property 'phoneNumber' found for type 'User'!
    // Khi M1 (Research Workspace) bổ sung phoneNumber (entity + migration) thì chỉ
    // cần bỏ comment lại là dùng được.
    // ---------------------------------------------------------------------
    // Optional<User> findByPhoneNumber(String phoneNumber);
    //
    // boolean existsByPhoneNumber(String phoneNumber);
}
